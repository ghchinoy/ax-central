// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

func TestNormalizeHTTPBase(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{in: "", want: ""},
		{in: "   ", want: ""},
		{in: "http://127.0.0.1:8080", want: "http://127.0.0.1:8080"},
		{in: "http://127.0.0.1:8080/", want: "http://127.0.0.1:8080"},
		{in: "https://agent.example.com", want: "https://agent.example.com"},
		{in: "https://agent.example.com:8443/", want: "https://agent.example.com:8443"},
		{in: "127.0.0.1:8080", want: "http://127.0.0.1:8080"},
		{in: "10.244.0.12", want: "http://10.244.0.12"},
		{in: "[::1]:8080", want: "http://[::1]:8080"},
		{in: "::1", want: "http://[::1]"},
		{in: "https://[::1]:8443/", want: "https://[::1]:8443"},
		{in: "  http://localhost:9000  ", want: "http://localhost:9000"},
	}
	for _, tc := range valid {
		got, err := normalizeHTTPBase(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("normalizeHTTPBase(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{
		"http://127.0.0.1:8080/admin",
		"127.0.0.1:8080/canary",
		"http://127.0.0.1:8080//",
		"http://127.0.0.1:8080?x=1",
		"http://127.0.0.1:8080?",
		"http://127.0.0.1:8080#",
		"http://127.0.0.1:8080/canary-internal#",
		"127.0.0.1:8080#frag",
		"http://user:pass@127.0.0.1:8080",
		"http://evil.com@127.0.0.1:8080",
		"user@127.0.0.1:8080",
		"ftp://127.0.0.1:8080",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"gopher://127.0.0.1:70",
		"http://",
		"http://:8080",
		"http://127.0.0.1:",
		"http://127.0.0.1:0",
		"http://127.0.0.1:65536",
		"http://127.0.0.1:abc",
		"http://127.0.0.1:8080 extra",
		"http://127.0.0.1:8080\\path",
		"//evil.com",
	}
	for _, in := range invalid {
		got, err := normalizeHTTPBase(in)
		if err == nil || got != "" {
			t.Errorf("normalizeHTTPBase(%q) = (%q, %v), want (\"\", non-nil error)", in, got, err)
		}
	}
}

func TestA2ARedirectsRejected(t *testing.T) {
	const canaryBody = "INTERNAL-CANARY-SECRET"
	var internalHits atomic.Int32
	internalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		internalHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"name":"` + canaryBody + `","result":{"text":"` + canaryBody + `"}}`))
	}))
	defer internalSrv.Close()

	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect} {
		t.Run(fmt.Sprintf("HTTP_%d", status), func(t *testing.T) {
			agentSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, internalSrv.URL+"/canary-internal", status)
			}))
			defer agentSrv.Close()

			app := NewApp()
			cardReq := A2ATargetRequest{Endpoint: agentSrv.URL}
			cardRes := app.ProbeAgentCard(cardReq)
			if cardRes.Available {
				t.Fatalf("app.ProbeAgentCard(%+v) Available = true, want false on HTTP %d redirect", cardReq, status)
			}
			if !strings.Contains(cardRes.Error, "redirect") {
				t.Fatalf("app.ProbeAgentCard(%+v) Error = %q, want error mentioning redirect", cardReq, cardRes.Error)
			}
			if strings.Contains(cardRes.RawJSON, canaryBody) || strings.Contains(cardRes.Error, canaryBody) {
				t.Fatalf("app.ProbeAgentCard(%+v) leaked canary body: %+v", cardReq, cardRes)
			}

			promptReq := A2APromptRequest{
				A2ATargetRequest: A2ATargetRequest{Endpoint: agentSrv.URL},
				Prompt:           "canary-check",
			}
			promptRes := app.SendA2APrompt(promptReq)
			if promptRes.OK {
				t.Fatalf("app.SendA2APrompt(%+v) OK = true, want false on HTTP %d redirect", promptReq, status)
			}
			if !strings.Contains(promptRes.Error, "redirect") {
				t.Fatalf("app.SendA2APrompt(%+v) Error = %q, want error mentioning redirect", promptReq, promptRes.Error)
			}
			if strings.Contains(promptRes.RawJSON, canaryBody) || strings.Contains(promptRes.Reply, canaryBody) || strings.Contains(promptRes.Error, canaryBody) {
				t.Fatalf("app.SendA2APrompt(%+v) leaked canary body: %+v", promptReq, promptRes)
			}
		})
	}

	if got := internalHits.Load(); got != 0 {
		t.Fatalf("internalSrv hit count = %d, want 0", got)
	}
}

func TestA2AMaliciousEndpointsRejected(t *testing.T) {
	const canaryBody = "INTERNAL-CANARY-SECRET"
	var internalHits atomic.Int32
	internalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		internalHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"name":"` + canaryBody + `","result":{"text":"` + canaryBody + `"}}`))
	}))
	defer internalSrv.Close()

	parsed, err := url.Parse(internalSrv.URL)
	if err != nil {
		t.Fatalf("url.Parse(%q) = %v, want nil", internalSrv.URL, err)
	}

	maliciousEndpoints := []string{
		internalSrv.URL + "/canary-internal#",
		internalSrv.URL + "/canary-internal",
		internalSrv.URL + "?x=1",
		internalSrv.URL + "#frag",
		"http://user:pass@" + parsed.Host,
		"ftp://" + parsed.Host,
	}

	app := NewApp()
	for _, ep := range maliciousEndpoints {
		cardReq := A2ATargetRequest{Endpoint: ep}
		cardRes := app.ProbeAgentCard(cardReq)
		if cardRes.Available || cardRes.Error == "" {
			t.Errorf("app.ProbeAgentCard(%+v) = %+v, want Available=false and non-empty Error", cardReq, cardRes)
		}
		if strings.Contains(cardRes.RawJSON, canaryBody) || strings.Contains(cardRes.Error, canaryBody) {
			t.Errorf("app.ProbeAgentCard(%+v) leaked canary body: %+v", cardReq, cardRes)
		}

		promptReq := A2APromptRequest{
			A2ATargetRequest: A2ATargetRequest{Endpoint: ep},
			Prompt:           "canary-check",
		}
		promptRes := app.SendA2APrompt(promptReq)
		if promptRes.OK || promptRes.Error == "" {
			t.Errorf("app.SendA2APrompt(%+v) = %+v, want OK=false and non-empty Error", promptReq, promptRes)
		}
		if strings.Contains(promptRes.RawJSON, canaryBody) || strings.Contains(promptRes.Reply, canaryBody) || strings.Contains(promptRes.Error, canaryBody) {
			t.Errorf("app.SendA2APrompt(%+v) leaked canary body: %+v", promptReq, promptRes)
		}
	}

	if got := internalHits.Load(); got != 0 {
		t.Fatalf("internalSrv hit count = %d, want 0", got)
	}
}

func TestSendA2APromptNonJSONErrorDoesNotLeakBody(t *testing.T) {
	const secretBody = "<html>secret internal stacktrace</html>"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(secretBody))
	}))
	defer srv.Close()

	app := NewApp()
	req := A2APromptRequest{
		A2ATargetRequest: A2ATargetRequest{Endpoint: srv.URL},
		Prompt:           "hello",
	}
	res := app.SendA2APrompt(req)
	if res.OK {
		t.Fatalf("app.SendA2APrompt(%+v) OK = true, want false", req)
	}
	if res.Error != "HTTP 500" {
		t.Fatalf("app.SendA2APrompt(%+v) Error = %q, want %q", req, res.Error, "HTTP 500")
	}
	if res.RawJSON != "" {
		t.Fatalf("app.SendA2APrompt(%+v) RawJSON = %q, want empty string", req, res.RawJSON)
	}
}
