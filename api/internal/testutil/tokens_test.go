package testutil

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/KaloyanYosifov/auth/authverify"
)

func requestWithToken(t *testing.T, iss *Issuer, token string) *http.Response {
	t.Helper()
	h := iss.Verifier.RequireUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, authverify.UserID(r.Context()))
	}))
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	req, err := http.NewRequest(http.MethodGet, srv.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func TestIssuerTokenPasses(t *testing.T) {
	const userID = "6f1c9a5e-0000-4000-8000-000000000001"
	iss := NewIssuer(t)

	resp := requestWithToken(t, iss, iss.Token(userID, "a@example.test", "mt-api"))

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != userID {
		t.Fatalf("body = %q, want %q", body, userID)
	}
}

func TestIssuerOtherAudienceFails(t *testing.T) {
	iss := NewIssuer(t)

	resp := requestWithToken(t, iss, iss.Token("6f1c9a5e-0000-4000-8000-000000000001", "a@example.test", "tg-api"))

	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", resp.StatusCode)
	}
}
