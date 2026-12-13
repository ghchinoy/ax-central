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
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/ax/pkg/apis/v1alpha1"
	ateapipb "go.ate.dev/substrate/api/ateapi/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/connectivity"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type fakeAXServer struct {
	v1alpha1.UnimplementedAXServer
	mu             sync.Mutex
	actions        []string
	resumeHook     func()
	inFlightMutate atomic.Int32
	maxInFlight    atomic.Int32
}

func (f *fakeAXServer) ListTasks(_ context.Context, req *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error) {
	return &v1alpha1.ListTasksResponse{
		Tasks: []*v1alpha1.Task{{
			Metadata: &v1alpha1.ObjectMeta{
				Name:       "triage-1",
				Atespace:   req.GetAtespace(),
				CreateTime: timestamppb.Now(),
			},
			Spec: &v1alpha1.TaskSpec{
				Profile: &v1alpha1.Profile{Image: "debian:12"},
				Gateway: &v1alpha1.GatewayRef{Name: "gemini-gw"},
				Debug:   true,
			},
			Status: &v1alpha1.TaskStatus{
				State: v1alpha1.TaskState_TASK_STATE_RUNNING,
				Actor: "triage-1",
			},
		}},
	}, nil
}

func (f *fakeAXServer) ListWorkspaces(_ context.Context, req *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
	return &v1alpha1.ListWorkspacesResponse{
		Workspaces: []*v1alpha1.Workspace{{
			Metadata: &v1alpha1.ObjectMeta{Name: "repo-ws", Atespace: req.GetAtespace()},
			Spec: &v1alpha1.WorkspaceSpec{
				Setup: &v1alpha1.WorkspaceSetup{
					Git: []*v1alpha1.GitRepo{{Name: "app", Repo: "https://example.com/app.git"}},
				},
			},
			Status: &v1alpha1.WorkspaceStatus{Phase: "Ready"},
		}},
	}, nil
}

func (f *fakeAXServer) ListModels(_ context.Context, req *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
	return &v1alpha1.ListModelsResponse{
		Models: []*v1alpha1.Model{{
			Metadata: &v1alpha1.ObjectMeta{Name: "gemini-fast", Atespace: req.GetAtespace()},
			Spec: &v1alpha1.ModelSpec{
				Provider:  "google",
				Model:     "gemini-3.8-flash",
				SecretKey: &v1alpha1.SecretKeyRef{Name: "gemini-key", Key: "api-key"},
			},
		}},
	}, nil
}

func (f *fakeAXServer) ListGateways(_ context.Context, req *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
	return &v1alpha1.ListGatewaysResponse{
		Gateways: []*v1alpha1.Gateway{{
			Metadata: &v1alpha1.ObjectMeta{Name: "gemini-gw", Atespace: req.GetAtespace()},
			Spec: &v1alpha1.GatewaySpec{
				Egress: []*ateapipb.EgressRule{{
					Https: &ateapipb.HttpsRule{
						Hostnames: []string{"generativelanguage.googleapis.com"},
						Effects: &ateapipb.HttpRuleEffects{
							ReplaceHeaders: []*ateapipb.CredentialHeader{{
								Header:        "x-goog-api-key",
								CredentialUri: "ate-secret://k8s.io/default/ax-system/gemini-key/api-key",
							}},
						},
					},
				}},
			},
		}},
	}, nil
}

func (f *fakeAXServer) SuspendTask(_ context.Context, req *v1alpha1.SuspendTaskRequest) (*v1alpha1.Task, error) {
	f.mu.Lock()
	f.actions = append(f.actions, "suspend:"+req.GetAtespace()+"/"+req.GetName())
	f.mu.Unlock()
	return &v1alpha1.Task{Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()}}, nil
}

func (f *fakeAXServer) ResumeTask(_ context.Context, req *v1alpha1.ResumeTaskRequest) (*v1alpha1.Task, error) {
	cur := f.inFlightMutate.Add(1)
	for {
		prev := f.maxInFlight.Load()
		if cur <= prev || f.maxInFlight.CompareAndSwap(prev, cur) {
			break
		}
	}
	defer f.inFlightMutate.Add(-1)
	if f.resumeHook != nil {
		f.resumeHook()
	}
	f.mu.Lock()
	f.actions = append(f.actions, "resume:"+req.GetAtespace()+"/"+req.GetName())
	f.mu.Unlock()
	return &v1alpha1.Task{Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()}}, nil
}

func (f *fakeAXServer) DeleteGateway(_ context.Context, req *v1alpha1.DeleteGatewayRequest) (*emptypb.Empty, error) {
	f.mu.Lock()
	f.actions = append(f.actions, "delete-gw:"+req.GetAtespace()+"/"+req.GetName())
	f.mu.Unlock()
	return &emptypb.Empty{}, nil
}

func TestAXDirectGRPCListAndMutate(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	fake := &fakeAXServer{}
	srv := grpc.NewServer()
	v1alpha1.RegisterAXServer(srv, fake)
	go func() { _ = srv.Serve(lis) }()
	defer srv.Stop()

	app := NewApp()
	target := AXTarget{
		ServerURL: lis.Addr().String(),
		Atespace:  "default",
	}

	snap := app.AXListScope(target)
	if !snap.OK || snap.Error != "" {
		t.Fatalf("AXListScope failed: %+v", snap)
	}
	if len(snap.Tasks) != 1 || snap.Tasks[0].Name != "triage-1" || snap.Tasks[0].State != "TASK_STATE_RUNNING" {
		t.Fatalf("unexpected tasks: %+v", snap.Tasks)
	}
	if len(snap.Workspaces) != 1 || snap.Workspaces[0].GitRepos != 1 {
		t.Fatalf("unexpected workspaces: %+v", snap.Workspaces)
	}
	if len(snap.Models) != 1 || snap.Models[0].SecretName != "gemini-key" {
		t.Fatalf("unexpected models: %+v", snap.Models)
	}
	if len(snap.Gateways) != 1 || snap.Gateways[0].Name != "gemini-gw" {
		t.Fatalf("unexpected gateways: %+v", snap.Gateways)
	}
	if len(snap.Gateways[0].Hosts) != 1 || snap.Gateways[0].Hosts[0] != "generativelanguage.googleapis.com" {
		t.Fatalf("unexpected gateway hosts: %+v", snap.Gateways[0].Hosts)
	}
	if len(snap.Gateways[0].SecretRefs) != 1 || snap.Gateways[0].SecretRefs[0].Name != "gemini-key" || snap.Gateways[0].SecretRefs[0].Key != "api-key" {
		t.Fatalf("unexpected gateway secret refs: %+v", snap.Gateways[0].SecretRefs)
	}

	for _, req := range []AXActionRequest{
		{Target: target, Kind: "task", Action: "suspend", Name: "triage-1"},
		{Target: target, Kind: "task", Action: "resume", Name: "triage-1"},
		{Target: target, Kind: "gateway", Action: "delete", Name: "gemini-gw"},
	} {
		if res := app.AXMutate(req); !res.OK {
			t.Fatalf("AXMutate(%+v) failed: %s", req, res.Error)
		}
	}
	if len(fake.actions) != 3 {
		t.Fatalf("recorded actions = %v, want 3", fake.actions)
	}
	app.shutdown(context.Background())
}

func startFakeAXServer(t *testing.T, addr string, fake *fakeAXServer) (net.Listener, *grpc.Server) {
	t.Helper()
	lis, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("net.Listen(%q): %v", addr, err)
	}
	srv := grpc.NewServer()
	v1alpha1.RegisterAXServer(srv, fake)
	go func() { _ = srv.Serve(lis) }()
	return lis, srv
}

func wrapDialCounter(d *axDialer) *atomic.Int64 {
	var count atomic.Int64
	base := d.dialFn
	d.dialFn = func(ctx context.Context, srvURL string, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, func(), error) {
		count.Add(1)
		return base(ctx, srvURL, target)
	}
	return &count
}

func TestAXPoolSingleflightAndConcurrency(t *testing.T) {
	// Release all 10 concurrent ResumeTask handlers once at least 5 are in flight
	// simultaneously, proving HTTP/2 multiplexing without a per-target dial lock.
	const concurrentCalls = 10
	var arrived atomic.Int32
	allReady := make(chan struct{})
	var closeReady sync.Once

	fake := &fakeAXServer{
		resumeHook: func() {
			if arrived.Add(1) >= 5 {
				closeReady.Do(func() { close(allReady) })
			}
			select {
			case <-allReady:
			case <-time.After(2 * time.Second):
			}
		},
	}
	lis, srv := startFakeAXServer(t, "127.0.0.1:0", fake)
	defer srv.Stop()

	app := NewApp()
	defer app.shutdown(context.Background())
	dials := wrapDialCounter(app.axDialer)

	target := AXTarget{ServerURL: lis.Addr().String(), Atespace: "default"}

	// 10 sequential AXListScope calls must share 1 dial.
	for i := range 10 {
		snap := app.AXListScope(target)
		if !snap.OK || snap.Error != "" {
			t.Fatalf("AXListScope #%d failed: %+v", i, snap)
		}
	}
	if got := dials.Load(); got != 1 {
		t.Fatalf("dial count after 10 sequential AXListScope calls = %d, want 1", got)
	}

	// 10 concurrent AXMutate calls must reuse the pooled connection and run in parallel.
	var wg sync.WaitGroup
	errs := make(chan string, concurrentCalls)
	for i := range concurrentCalls {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			res := app.AXMutate(AXActionRequest{
				Target: target,
				Kind:   "task",
				Action: "resume",
				Name:   fmt.Sprintf("task-%d", idx),
			})
			if !res.OK {
				errs <- res.Error
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatalf("concurrent AXMutate failed: %s", e)
	}
	if got := dials.Load(); got != 1 {
		t.Fatalf("dial count after 10 sequential AXListScope + 10 concurrent AXMutate = %d, want 1", got)
	}
	if maxConc := fake.maxInFlight.Load(); maxConc < 5 {
		t.Fatalf("max concurrent AXMutate in flight = %d, want >= 5", maxConc)
	}

	// Also verify cold-start singleflight: 10 concurrent AXMutate calls on a fresh
	// dialer trigger exactly 1 dial.
	coldApp := NewApp()
	defer coldApp.shutdown(context.Background())
	coldDials := wrapDialCounter(coldApp.axDialer)
	var coldWG sync.WaitGroup
	for i := range concurrentCalls {
		coldWG.Add(1)
		go func(idx int) {
			defer coldWG.Done()
			res := coldApp.AXMutate(AXActionRequest{
				Target: target,
				Kind:   "task",
				Action: "suspend",
				Name:   fmt.Sprintf("cold-task-%d", idx),
			})
			if !res.OK {
				t.Errorf("cold concurrent AXMutate #%d failed: %s", idx, res.Error)
			}
		}(i)
	}
	coldWG.Wait()
	if got := coldDials.Load(); got != 1 {
		t.Fatalf("cold-start concurrent dial count = %d, want 1", got)
	}
}

func TestAXPoolEvictsAndRedialsOnServerRestartAndShutdown(t *testing.T) {
	fake1 := &fakeAXServer{}
	lis1, srv1 := startFakeAXServer(t, "127.0.0.1:0", fake1)
	addr := lis1.Addr().String()

	app := NewApp()
	defer app.shutdown(context.Background())
	dials := wrapDialCounter(app.axDialer)

	target := AXTarget{ServerURL: addr, Atespace: "default"}
	if snap := app.AXListScope(target); !snap.OK {
		t.Fatalf("initial AXListScope failed: %+v", snap)
	}
	if got := dials.Load(); got != 1 {
		t.Fatalf("initial dial count = %d, want 1", got)
	}

	key := targetKey(normalizeServerURL(target.ServerURL), target)
	app.axDialer.mu.RLock()
	conn1 := app.axDialer.conns[key].conn
	app.axDialer.mu.RUnlock()

	// Stop server #1: next RPC fails with Unavailable and evicts conn1.
	srv1.Stop()
	_ = lis1.Close()

	if snap := app.AXListScope(target); snap.OK {
		t.Fatalf("expected AXListScope to fail while server is down")
	}
	if state := conn1.GetState(); state != connectivity.Shutdown {
		t.Fatalf("evicted conn1 state = %v, want Shutdown", state)
	}

	// Restart server #2 on the same address: next call must redial and succeed.
	fake2 := &fakeAXServer{}
	_, srv2 := startFakeAXServer(t, addr, fake2)
	defer srv2.Stop()

	if snap := app.AXListScope(target); !snap.OK {
		t.Fatalf("AXListScope after server restart failed: %+v", snap)
	}
	if got := dials.Load(); got != 2 {
		t.Fatalf("dial count after server restart = %d, want 2", got)
	}

	app.axDialer.mu.RLock()
	conn2 := app.axDialer.conns[key].conn
	app.axDialer.mu.RUnlock()

	// Pointer-checked invalidate with stale conn1 must NOT evict conn2.
	app.axDialer.invalidate(key, conn1)
	if state := conn2.GetState(); state == connectivity.Shutdown {
		t.Fatalf("stale invalidate(conn1) unexpectedly closed conn2")
	}

	// Manually transition conn2 to Shutdown: next call must evict and redial.
	_ = conn2.Close()
	if snap := app.AXListScope(target); !snap.OK {
		t.Fatalf("AXListScope after conn2 Shutdown failed: %+v", snap)
	}
	if got := dials.Load(); got != 3 {
		t.Fatalf("dial count after conn2 Shutdown = %d, want 3", got)
	}
}

func TestAXDialerDoesNotMutateKubeconfigEnv(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix child-process kubectl port-forward isolation test")
	}

	const sentinelKubeconfig = "/tmp/ax-central-sentinel-kubeconfig"
	const customKubeconfig = "/tmp/ax-central-custom-kind-kubeconfig.yaml"
	t.Setenv("KUBECONFIG", sentinelKubeconfig)

	fake := &fakeAXServer{}
	lis, srv := startFakeAXServer(t, "127.0.0.1:0", fake)
	defer srv.Stop()
	_, port, err := net.SplitHostPort(lis.Addr().String())
	if err != nil {
		t.Fatalf("SplitHostPort: %v", err)
	}

	// Create a fake kubectl that verifies it received customKubeconfig in its
	// child process env and advertises the loopback fakeAXServer port.
	binDir := t.TempDir()
	kubectlPath := filepath.Join(binDir, "kubectl")
	script := fmt.Sprintf(`#!/bin/sh
if [ "$KUBECONFIG" != "%s" ]; then
  echo "unexpected KUBECONFIG=$KUBECONFIG" >&2
  exit 1
fi
echo "Forwarding from 127.0.0.1:%s -> 8080"
sleep 30
`, customKubeconfig, port)
	if err := os.WriteFile(kubectlPath, []byte(script), 0o755); err != nil {
		t.Fatalf("WriteFile fake kubectl: %v", err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	// Continuously verify os.Getenv("KUBECONFIG") is never mutated during dialing.
	stopCheck := make(chan struct{})
	var envMutated atomic.Bool
	go func() {
		for {
			select {
			case <-stopCheck:
				return
			default:
				if os.Getenv("KUBECONFIG") != sentinelKubeconfig {
					envMutated.Store(true)
				}
			}
		}
	}()

	app := NewApp()
	defer app.shutdown(context.Background())

	snap := app.AXListScope(AXTarget{
		Context:    "kind-ax-test",
		Namespace:  "ax-system",
		Kubeconfig: customKubeconfig,
		Atespace:   "default",
	})
	close(stopCheck)

	if !snap.OK || snap.Error != "" {
		t.Fatalf("AXListScope with custom Kubeconfig failed: %+v", snap)
	}
	if envMutated.Load() || os.Getenv("KUBECONFIG") != sentinelKubeconfig {
		t.Fatalf("process KUBECONFIG was mutated: got %q, want %q", os.Getenv("KUBECONFIG"), sentinelKubeconfig)
	}
}

func TestAppShutdownClosesPooledConns(t *testing.T) {
	lis1, srv1 := startFakeAXServer(t, "127.0.0.1:0", &fakeAXServer{})
	defer srv1.Stop()
	lis2, srv2 := startFakeAXServer(t, "127.0.0.1:0", &fakeAXServer{})
	defer srv2.Stop()

	app := NewApp()
	t1 := AXTarget{ServerURL: lis1.Addr().String(), Atespace: "default"}
	t2 := AXTarget{ServerURL: lis2.Addr().String(), Atespace: "default"}

	if snap := app.AXListScope(t1); !snap.OK {
		t.Fatalf("AXListScope(t1) failed: %+v", snap)
	}
	if snap := app.AXListScope(t2); !snap.OK {
		t.Fatalf("AXListScope(t2) failed: %+v", snap)
	}

	app.axDialer.mu.RLock()
	conns := make([]*grpc.ClientConn, 0, len(app.axDialer.conns))
	for _, pc := range app.axDialer.conns {
		conns = append(conns, pc.conn)
	}
	app.axDialer.mu.RUnlock()
	if len(conns) != 2 {
		t.Fatalf("pooled conn count = %d, want 2", len(conns))
	}

	app.shutdown(context.Background())

	for i, c := range conns {
		if state := c.GetState(); state != connectivity.Shutdown {
			t.Fatalf("conn[%d] state after App.shutdown = %v, want Shutdown", i, state)
		}
	}
	app.axDialer.mu.RLock()
	remaining := len(app.axDialer.conns)
	app.axDialer.mu.RUnlock()
	if remaining != 0 {
		t.Fatalf("pooled conns remaining after App.shutdown = %d, want 0", remaining)
	}
}

func TestAXDialerSingleflightRespectsCallerCancel(t *testing.T) {
	lis, srv := startFakeAXServer(t, "127.0.0.1:0", &fakeAXServer{})
	defer srv.Stop()

	d := newAXDialer()
	defer d.Close()

	dialStarted := make(chan struct{})
	releaseDial := make(chan struct{})
	var dialCount atomic.Int64
	d.dialFn = func(ctx context.Context, srvURL string, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, func(), error) {
		dialCount.Add(1)
		close(dialStarted)
		<-releaseDial
		return dialAX(ctx, srvURL, target)
	}

	target := AXTarget{ServerURL: lis.Addr().String()}
	ctx1, cancel1 := context.WithCancel(context.Background())
	err1Ch := make(chan error, 1)
	go func() {
		_, _, err := d.dial(ctx1, target)
		err1Ch <- err
	}()

	<-dialStarted

	err2Ch := make(chan error, 1)
	go func() {
		_, _, err := d.dial(context.Background(), target)
		err2Ch <- err
	}()

	// Cancel caller 1 while dial is in flight: it must unblock promptly.
	cancel1()
	select {
	case err := <-err1Ch:
		if err == nil || !strings.Contains(err.Error(), "context canceled") {
			t.Fatalf("caller 1 err = %v, want context canceled", err)
		}
	case <-time.After(time.Second):
		t.Fatal("caller 1 did not unblock on ctx cancellation")
	}

	// Release the single in-flight dial: caller 2 must succeed with dialCount == 1.
	close(releaseDial)
	select {
	case err := <-err2Ch:
		if err != nil {
			t.Fatalf("caller 2 failed: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("caller 2 did not complete after dial released")
	}
	if got := dialCount.Load(); got != 1 {
		t.Fatalf("dialCount = %d, want 1", got)
	}
}

func TestAXListScopeLoopbackBenchmark(t *testing.T) {
	lis, srv := startFakeAXServer(t, "127.0.0.1:0", &fakeAXServer{})
	defer srv.Stop()

	app := NewApp()
	defer app.shutdown(context.Background())
	dials := wrapDialCounter(app.axDialer)

	target := AXTarget{ServerURL: lis.Addr().String(), Atespace: "default"}
	const samples = 10
	durations := make([]time.Duration, 0, samples)
	for i := range samples {
		start := time.Now()
		snap := app.AXListScope(target)
		dur := time.Since(start)
		if !snap.OK {
			t.Fatalf("sample %d failed: %s", i, snap.Error)
		}
		durations = append(durations, dur)
	}
	sort.Slice(durations, func(i, j int) bool { return durations[i] < durations[j] })
	median := (durations[samples/2-1] + durations[samples/2]) / 2
	t.Logf("loopback AXListScope pooled: dials=%d median=%v samples=%v", dials.Load(), median, durations)
	if got := dials.Load(); got != 1 {
		t.Fatalf("dial count across %d samples = %d, want 1", samples, got)
	}
}
