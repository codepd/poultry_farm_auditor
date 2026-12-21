package utils

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestS3PresignGetURLWithCreds(t *testing.T) {
	creds := &AWSCredentials{
		AccessKeyID:     "AKIAIOSFODNN7EXAMPLE",
		SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		SessionToken:    "test-session-token",
	}

	urlStr, err := S3PresignGetURLWithCreds(creds, "my-bucket", "ap-south-1", "tenant/2026/ledger.pdf", time.Hour)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !strings.HasPrefix(urlStr, "https://my-bucket.s3.ap-south-1.amazonaws.com/tenant/2026/ledger.pdf?") {
		t.Fatalf("unexpected presigned URL prefix: %s", urlStr)
	}
	if !strings.Contains(urlStr, "X-Amz-Signature=") || !strings.Contains(urlStr, "X-Amz-Security-Token=") {
		t.Fatalf("expected SigV4 signature and session token in URL: %s", urlStr)
	}
}

func TestResolveAWSCredentials_EKSPodIdentity(t *testing.T) {
	exp := time.Now().UTC().Add(1 * time.Hour).Truncate(time.Second)
	expStr := exp.Format(time.RFC3339)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "test-projected-jwt" {
			http.Error(w, "unauthorized: "+got, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"AccessKeyId":"ASIATESTPODID","SecretAccessKey":"secret-pod-id","Token":"session-pod-id","Expiration":%q}`, expStr)
	}))
	defer srv.Close()

	tokenPath := filepath.Join(t.TempDir(), "pod-identity-token")
	if err := os.WriteFile(tokenPath, []byte("test-projected-jwt\n"), 0600); err != nil {
		t.Fatalf("failed to write token file: %v", err)
	}

	cachedCredsLock.Lock()
	oldCreds, oldErr, oldErrUntil := cachedCreds, cachedCredsErr, cachedCredsErrUntil
	cachedCreds, cachedCredsErr, cachedCredsErrUntil = nil, nil, time.Time{}
	cachedCredsLock.Unlock()
	t.Cleanup(func() {
		cachedCredsLock.Lock()
		cachedCreds, cachedCredsErr, cachedCredsErrUntil = oldCreds, oldErr, oldErrUntil
		cachedCredsLock.Unlock()
	})

	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "")
	t.Setenv("AWS_SESSION_TOKEN", "")
	t.Setenv("AWS_CONTAINER_CREDENTIALS_FULL_URI", srv.URL)
	t.Setenv("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE", tokenPath)

	creds, err := ResolveAWSCredentials("")
	if err != nil {
		t.Fatalf("unexpected error resolving EKS Pod Identity creds: %v", err)
	}
	if creds.AccessKeyID != "ASIATESTPODID" || creds.SecretAccessKey != "secret-pod-id" || creds.SessionToken != "session-pod-id" {
		t.Fatalf("unexpected creds: %+v", creds)
	}
	if !creds.Expiration.Equal(exp) {
		t.Fatalf("expected expiration %v, got %v", exp, creds.Expiration)
	}

	urlStr, err := S3PresignGetURLWithCreds(creds, "my-bucket", "ap-south-1", "tenant/2026/ledger.pdf", time.Hour)
	if err != nil {
		t.Fatalf("unexpected error presigning URL with pod identity creds: %v", err)
	}
	if !strings.Contains(urlStr, "X-Amz-Security-Token=session-pod-id") {
		t.Fatalf("expected session token in presigned URL: %s", urlStr)
	}
}
