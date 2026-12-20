package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/KaloyanYosifov/auth/authverify"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/alerts"
	"github.com/KaloyanYosifov/money-tracker/api/internal/config"
	"github.com/KaloyanYosifov/money-tracker/api/internal/db"
	"github.com/KaloyanYosifov/money-tracker/api/internal/httpserver"
	"github.com/KaloyanYosifov/money-tracker/api/internal/insights"
	"github.com/KaloyanYosifov/money-tracker/api/internal/notify"
	"github.com/KaloyanYosifov/money-tracker/api/internal/prices"
)

// questionPollInterval is how often the worker looks for pending insight
// questions.
const questionPollInterval = 5 * time.Second

// advisorPollInterval is how often the worker looks for pending advisor runs.
const advisorPollInterval = 5 * time.Second

const alertCheckTimeout = 30 * time.Second

const usage = "usage: mtapi <serve|migrate|insights>"

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}

	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(logger)
	case "migrate":
		err = migrate()
	case "insights":
		err = insightsCmd(os.Args[2:], logger)
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		logger.Error("command failed", "command", os.Args[1], "error", err)
		os.Exit(1)
	}
}

func migrate() error {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return errors.New("DATABASE_URL is required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	return db.Migrate(ctx, url)
}

func serve(logger *slog.Logger) error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	verifier, err := authverify.New(authverify.Config{
		Issuer:   cfg.AuthIssuer,
		JWKSURL:  cfg.AuthJWKSURL,
		Audience: "mt-api",
	})
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	srv := httpserver.New(cfg, logger, pool, verifier)

	// The workers must stop before pool.Close, so the shutdown path waits for
	// them explicitly. They log through the default logger.
	slog.SetDefault(logger)
	var workers sync.WaitGroup
	if aiURL := strings.TrimSpace(os.Getenv("AI_BASE_URL")); aiURL != "" {
		client := aiclient.New(aiURL, nil)
		workers.Go(func() {
			insights.RunWorker(ctx, pool, client, questionPollInterval)
		})
		workers.Go(func() {
			insights.RunAdvisorWorker(ctx, pool, client, advisorPollInterval)
		})
		logger.Info("insights question and advisor workers started")
	} else {
		logger.Info("AI_BASE_URL is not set: the insights question and advisor workers are off")
	}
	if cfg.PricesEnabled {
		var src prices.PriceSource = prices.NewYahoo(cfg.PricesSourceURL, nil)
		if cfg.PricesFake {
			src = prices.NewFake()
		}
		sender := notify.NewNtfy(cfg.NtfyURL, cfg.NtfyToken, nil)
		afterSave := func(ctx context.Context, instrumentID string) {
			ctx, cancel := context.WithTimeout(ctx, alertCheckTimeout)
			defer cancel()
			today := time.Now().UTC().Format(time.DateOnly)
			if err := alerts.CheckInstrument(ctx, pool, sender, instrumentID, today); err != nil {
				slog.Error("rule alert check failed", "instrument_id", instrumentID, "err", err)
			}
		}
		workers.Go(func() {
			prices.RunWorker(ctx, pool, src, cfg.PricesInterval, afterSave)
		})
		logger.Info("price worker started", "fake", cfg.PricesFake, "interval", cfg.PricesInterval.String())
	} else {
		logger.Info("PRICES_ENABLED is false: the price worker is off")
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("listening", "addr", srv.Addr)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		stop()
		workers.Wait()
		return err
	case <-ctx.Done():
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err = srv.Shutdown(shutdownCtx)
	workers.Wait()
	if err != nil {
		return err
	}
	if err := <-errCh; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
