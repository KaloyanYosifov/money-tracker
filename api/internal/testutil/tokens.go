package testutil

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/KaloyanYosifov/auth/authverify"
	"github.com/golang-jwt/jwt/v5"
)

const (
	testIssuer = "https://auth.example.com"
	testKid    = "test-key"
)

// Issuer signs access tokens like the auth service and serves its public key
// as a JWKS. Verifier accepts its tokens for the audience mt-api.
type Issuer struct {
	Verifier *authverify.Verifier

	t   testing.TB
	key ed25519.PrivateKey
}

// NewIssuer starts a JWKS server that t.Cleanup closes.
func NewIssuer(t testing.TB) *Issuer {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /keys", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]string{{
				"kty": "OKP",
				"crv": "Ed25519",
				"alg": "EdDSA",
				"kid": testKid,
				"x":   base64.RawURLEncoding.EncodeToString(pub),
			}},
		})
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	v, err := authverify.New(authverify.Config{
		Issuer:   testIssuer,
		JWKSURL:  srv.URL + "/keys",
		Audience: "mt-api",
	})
	if err != nil {
		t.Fatal(err)
	}
	return &Issuer{Verifier: v, t: t, key: priv}
}

// Token returns an access token for the user that is valid for 10 minutes.
func (i *Issuer) Token(userID, email, audience string) string {
	i.t.Helper()
	now := time.Now()
	claims := struct {
		jwt.RegisteredClaims
		Email string `json:"email"`
	}{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    testIssuer,
			Subject:   userID,
			Audience:  jwt.ClaimStrings{audience},
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(10 * time.Minute)),
		},
		Email: email,
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims)
	tok.Header["kid"] = testKid
	s, err := tok.SignedString(i.key)
	if err != nil {
		i.t.Fatal(err)
	}
	return s
}
