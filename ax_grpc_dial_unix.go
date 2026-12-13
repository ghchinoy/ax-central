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

//go:build !windows

package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	axclient "github.com/google/ax/client"
	"github.com/google/ax/pkg/apis/v1alpha1"
	"google.golang.org/grpc"
)

var kubePortForwardRe = regexp.MustCompile(`Forwarding from .*:(\d+)\s+->`)

func dialAX(ctx context.Context, srvURL string, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, func(), error) {
	if srvURL == "" && strings.TrimSpace(target.Kubeconfig) != "" {
		localURL, cleanup, err := startKubeconfigPortForward(ctx, target)
		if err != nil {
			return nil, nil, nil, err
		}
		c, conn, err := axclient.Dial(ctx, axclient.Options{ServerURL: localURL})
		if err != nil {
			cleanup()
			return nil, nil, nil, err
		}
		return c, conn, cleanup, nil
	}

	c, conn, err := axclient.Dial(ctx, axclient.Options{
		ServerURL: srvURL,
		Context:   strings.TrimSpace(target.Context),
		Namespace: strings.TrimSpace(target.Namespace),
	})
	return c, conn, nil, err
}

func resolveKubectlBin() (string, error) {
	if bin, err := exec.LookPath("kubectl"); err == nil {
		return bin, nil
	}
	if home, err := os.UserHomeDir(); err == nil {
		candidate := filepath.Join(home, ".ax", "bin", "kubectl")
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", axclient.ErrKubectlNotFound
}

func envWithKubeconfig(kubeconfig string) []string {
	base := os.Environ()
	out := make([]string, 0, len(base)+1)
	for _, kv := range base {
		if strings.HasPrefix(kv, "KUBECONFIG=") {
			continue
		}
		out = append(out, kv)
	}
	out = append(out, "KUBECONFIG="+kubeconfig)
	return out
}

// startKubeconfigPortForward spawns kubectl port-forward with KUBECONFIG scoped
// strictly to the child process environment (never mutating os.Setenv).
func startKubeconfigPortForward(ctx context.Context, target AXTarget) (string, func(), error) {
	kubectlBin, err := resolveKubectlBin()
	if err != nil {
		return "", nil, err
	}

	ns := strings.TrimSpace(target.Namespace)
	if ns == "" {
		ns = v1alpha1.DefaultSystemNamespace
	}

	var args []string
	if kubeCtx := strings.TrimSpace(target.Context); kubeCtx != "" {
		args = append(args, "--context", kubeCtx)
	}
	args = append(args, "port-forward", "-n", ns, "svc/ax-server", ":8080")

	cmd := exec.Command(kubectlBin, args...)
	cmd.Env = envWithKubeconfig(strings.TrimSpace(target.Kubeconfig))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	pr, pw, err := os.Pipe()
	if err != nil {
		return "", nil, fmt.Errorf("creating port-forward pipe: %w", err)
	}
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pr.Close()
		_ = pw.Close()
		return "", nil, fmt.Errorf("spawning kubectl port-forward: %w", err)
	}
	_ = pw.Close()

	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()

	portCh := make(chan int, 1)
	errCh := make(chan error, 1)
	go func() {
		defer func() { _ = pr.Close() }()
		buf := make([]byte, 1024)
		var out strings.Builder
		sentPort := false
		for {
			n, rerr := pr.Read(buf)
			if n > 0 && !sentPort {
				out.Write(buf[:n])
				if m := kubePortForwardRe.FindStringSubmatch(out.String()); len(m) > 1 {
					if p, cerr := strconv.Atoi(m[1]); cerr == nil && p > 0 {
						sentPort = true
						portCh <- p
						_, _ = io.Copy(io.Discard, pr)
						return
					}
				}
			}
			if rerr != nil {
				if !sentPort {
					errCh <- fmt.Errorf("kubectl port-forward exited: %s", strings.TrimSpace(out.String()))
				}
				return
			}
		}
	}()

	cleanup := func() {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
			_ = cmd.Process.Kill()
		}
		<-exited
	}

	timer := time.NewTimer(8 * time.Second)
	defer timer.Stop()

	select {
	case port := <-portCh:
		return fmt.Sprintf("http://127.0.0.1:%d", port), cleanup, nil
	case err := <-errCh:
		cleanup()
		return "", nil, err
	case <-timer.C:
		cleanup()
		return "", nil, fmt.Errorf("timed out waiting for kubectl port-forward")
	case <-ctx.Done():
		cleanup()
		return "", nil, ctx.Err()
	}
}
