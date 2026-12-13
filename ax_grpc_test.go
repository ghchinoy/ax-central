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
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"reflect"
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
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/connectivity"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/structpb"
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

func (f *fakeAXServer) GetTask(_ context.Context, req *v1alpha1.GetTaskRequest) (*v1alpha1.Task, error) {
	if req.GetName() == "missing" {
		return nil, status.Error(codes.NotFound, "task not found")
	}
	return &v1alpha1.Task{
		Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()},
		Spec: &v1alpha1.TaskSpec{
			Profile: &v1alpha1.Profile{Image: "debian:12"},
			Debug:   true,
		},
		Status: &v1alpha1.TaskStatus{State: v1alpha1.TaskState_TASK_STATE_RUNNING},
	}, nil
}

func (f *fakeAXServer) GetWorkspace(_ context.Context, req *v1alpha1.GetWorkspaceRequest) (*v1alpha1.Workspace, error) {
	return &v1alpha1.Workspace{
		Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()},
		Status:   &v1alpha1.WorkspaceStatus{Phase: "Ready"},
	}, nil
}

func (f *fakeAXServer) GetModel(_ context.Context, req *v1alpha1.GetModelRequest) (*v1alpha1.Model, error) {
	return &v1alpha1.Model{
		Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()},
		Spec:     &v1alpha1.ModelSpec{Provider: "google", Model: "gemini-3.8-flash"},
	}, nil
}

func (f *fakeAXServer) GetGateway(_ context.Context, req *v1alpha1.GetGatewayRequest) (*v1alpha1.Gateway, error) {
	return &v1alpha1.Gateway{
		Metadata: &v1alpha1.ObjectMeta{Name: req.GetName(), Atespace: req.GetAtespace()},
		Spec: &v1alpha1.GatewaySpec{
			Egress: []*ateapipb.EgressRule{{
				Https: &ateapipb.HttpsRule{Hostnames: []string{"generativelanguage.googleapis.com"}},
			}},
		},
	}, nil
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

	beforeYAMLCalls := protoToYAMLCalls.Load()
	snap := app.AXListScope(target)
	if after := protoToYAMLCalls.Load(); after != beforeYAMLCalls {
		t.Fatalf("AXListScope invoked protoToYAML %d times, want 0", after-beforeYAMLCalls)
	}
	if !snap.OK || snap.Error != "" {
		t.Fatalf("AXListScope failed: %+v", snap)
	}
	if len(snap.Tasks) != 1 || snap.Tasks[0].Name != "triage-1" || snap.Tasks[0].State != "TASK_STATE_RUNNING" {
		t.Fatalf("unexpected tasks: %+v", snap.Tasks)
	}
	if snap.Tasks[0].Manifest != "" || snap.Workspaces[0].Manifest != "" || snap.Models[0].Manifest != "" || snap.Gateways[0].Manifest != "" {
		t.Fatalf("expected empty Manifest fields on list items")
	}
	if rawJSON, err := json.Marshal(snap); err != nil {
		t.Fatalf("json.Marshal(snap): %v", err)
	} else if strings.Contains(string(rawJSON), `"manifest"`) {
		t.Fatalf("expected manifest key omitted from AXListSnapshot JSON, got: %s", string(rawJSON))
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

type configurableAXServer struct {
	v1alpha1.UnimplementedAXServer

	listTasksFn      func(context.Context, *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error)
	listWorkspacesFn func(context.Context, *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error)
	listModelsFn     func(context.Context, *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error)
	listGatewaysFn   func(context.Context, *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error)
}

func (s *configurableAXServer) ListTasks(ctx context.Context, req *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error) {
	if s.listTasksFn != nil {
		return s.listTasksFn(ctx, req)
	}
	return (&fakeAXServer{}).ListTasks(ctx, req)
}

func (s *configurableAXServer) ListWorkspaces(ctx context.Context, req *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
	if s.listWorkspacesFn != nil {
		return s.listWorkspacesFn(ctx, req)
	}
	return (&fakeAXServer{}).ListWorkspaces(ctx, req)
}

func (s *configurableAXServer) ListModels(ctx context.Context, req *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
	if s.listModelsFn != nil {
		return s.listModelsFn(ctx, req)
	}
	return (&fakeAXServer{}).ListModels(ctx, req)
}

func (s *configurableAXServer) ListGateways(ctx context.Context, req *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
	if s.listGatewaysFn != nil {
		return s.listGatewaysFn(ctx, req)
	}
	return (&fakeAXServer{}).ListGateways(ctx, req)
}

func startFakeAXGRPC(t *testing.T, impl v1alpha1.AXServer) AXTarget {
	t.Helper()
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen() error = %v", err)
	}
	srv := grpc.NewServer()
	v1alpha1.RegisterAXServer(srv, impl)
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)
	return AXTarget{
		ServerURL: lis.Addr().String(),
		Atespace:  "default",
	}
}

func TestAXListScopeAsymmetricErrors(t *testing.T) {
	t.Run("ListTasks error cancels siblings and returns non-nil empty auxiliary slices", func(t *testing.T) {
		var siblingCancelled atomic.Int32
		blockUntilCanceled := func(ctx context.Context) error {
			select {
			case <-ctx.Done():
				siblingCancelled.Add(1)
				return ctx.Err()
			case <-time.After(3 * time.Second):
				return nil
			}
		}

		srv := &configurableAXServer{
			listTasksFn: func(_ context.Context, req *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error) {
				if req.GetPageToken() == "" {
					return &v1alpha1.ListTasksResponse{
						Tasks: []*v1alpha1.Task{{
							Metadata: &v1alpha1.ObjectMeta{Name: "task-page-1", Atespace: req.GetAtespace()},
							Status:   &v1alpha1.TaskStatus{State: v1alpha1.TaskState_TASK_STATE_RUNNING},
						}},
						NextPageToken: "page-2",
					}, nil
				}
				return nil, status.Error(codes.Unavailable, "tasks backend down")
			},
			listWorkspacesFn: func(ctx context.Context, _ *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
				if err := blockUntilCanceled(ctx); err != nil {
					return nil, err
				}
				return &v1alpha1.ListWorkspacesResponse{}, nil
			},
			listModelsFn: func(ctx context.Context, _ *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
				if err := blockUntilCanceled(ctx); err != nil {
					return nil, err
				}
				return &v1alpha1.ListModelsResponse{}, nil
			},
			listGatewaysFn: func(ctx context.Context, _ *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
				if err := blockUntilCanceled(ctx); err != nil {
					return nil, err
				}
				return &v1alpha1.ListGatewaysResponse{}, nil
			},
		}

		target := startFakeAXGRPC(t, srv)
		start := time.Now()
		snap := listAXScope(t.Context(), newAXDialer(), target)
		elapsed := time.Since(start)

		if snap.OK {
			t.Fatalf("listAXScope(ListTasks error).OK = true, want false")
		}
		if !strings.Contains(snap.Error, "tasks backend down") {
			t.Fatalf("listAXScope(ListTasks error).Error = %q, want substring %q", snap.Error, "tasks backend down")
		}
		if len(snap.Tasks) != 1 || snap.Tasks[0].Name != "task-page-1" {
			t.Fatalf("listAXScope(ListTasks error).Tasks = %+v, want 1 task from page 1", snap.Tasks)
		}
		if snap.Workspaces == nil || len(snap.Workspaces) != 0 {
			t.Fatalf("listAXScope(ListTasks error).Workspaces = %#v, want empty non-nil slice", snap.Workspaces)
		}
		if snap.Models == nil || len(snap.Models) != 0 {
			t.Fatalf("listAXScope(ListTasks error).Models = %#v, want empty non-nil slice", snap.Models)
		}
		if snap.Gateways == nil || len(snap.Gateways) != 0 {
			t.Fatalf("listAXScope(ListTasks error).Gateways = %#v, want empty non-nil slice", snap.Gateways)
		}
		if elapsed > 2*time.Second {
			t.Fatalf("listAXScope(ListTasks error) elapsed = %v, want prompt sibling cancellation (< 2s)", elapsed)
		}
		if got := siblingCancelled.Load(); got == 0 {
			t.Fatalf("siblingCancelled = %d, want > 0 (sibling RPCs should observe cancellation)", got)
		}

		raw, err := json.Marshal(snap)
		if err != nil {
			t.Fatalf("json.Marshal(snap) error = %v", err)
		}
		if strings.Contains(string(raw), ":null") {
			t.Fatalf("json.Marshal(snap) = %s, want non-null slices", raw)
		}
	})

	auxCases := []struct {
		name      string
		configure func(*configurableAXServer)
		verify    func(*testing.T, AXListSnapshot)
	}{
		{
			name: "ListWorkspaces error keeps partial pages and returns OK",
			configure: func(s *configurableAXServer) {
				s.listWorkspacesFn = func(_ context.Context, req *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
					if req.GetPageToken() == "" {
						return &v1alpha1.ListWorkspacesResponse{
							Workspaces: []*v1alpha1.Workspace{{
								Metadata: &v1alpha1.ObjectMeta{Name: "ws-page-1", Atespace: req.GetAtespace()},
							}},
							NextPageToken: "page-2",
						}, nil
					}
					return nil, status.Error(codes.Internal, "workspace page 2 error")
				}
			},
			verify: func(t *testing.T, snap AXListSnapshot) {
				t.Helper()
				if len(snap.Workspaces) != 1 || snap.Workspaces[0].Name != "ws-page-1" {
					t.Fatalf("snap.Workspaces = %+v, want 1 workspace from page 1", snap.Workspaces)
				}
				if len(snap.Tasks) != 1 || len(snap.Models) != 1 || len(snap.Gateways) != 1 {
					t.Fatalf("sibling counts = %d/%d/%d, want 1/1/1", len(snap.Tasks), len(snap.Models), len(snap.Gateways))
				}
			},
		},
		{
			name: "ListModels error returns OK with other resources intact",
			configure: func(s *configurableAXServer) {
				s.listModelsFn = func(_ context.Context, _ *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
					return nil, status.Error(codes.Internal, "models error")
				}
			},
			verify: func(t *testing.T, snap AXListSnapshot) {
				t.Helper()
				if snap.Models == nil || len(snap.Models) != 0 {
					t.Fatalf("snap.Models = %#v, want empty non-nil slice", snap.Models)
				}
				if len(snap.Tasks) != 1 || len(snap.Workspaces) != 1 || len(snap.Gateways) != 1 {
					t.Fatalf("sibling counts = %d/%d/%d, want 1/1/1", len(snap.Tasks), len(snap.Workspaces), len(snap.Gateways))
				}
			},
		},
		{
			name: "ListGateways error returns OK with other resources intact",
			configure: func(s *configurableAXServer) {
				s.listGatewaysFn = func(_ context.Context, _ *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
					return nil, status.Error(codes.Internal, "gateways error")
				}
			},
			verify: func(t *testing.T, snap AXListSnapshot) {
				t.Helper()
				if snap.Gateways == nil || len(snap.Gateways) != 0 {
					t.Fatalf("snap.Gateways = %#v, want empty non-nil slice", snap.Gateways)
				}
				if len(snap.Tasks) != 1 || len(snap.Workspaces) != 1 || len(snap.Models) != 1 {
					t.Fatalf("sibling counts = %d/%d/%d, want 1/1/1", len(snap.Tasks), len(snap.Workspaces), len(snap.Models))
				}
			},
		},
	}

	for _, tc := range auxCases {
		t.Run(tc.name, func(t *testing.T) {
			srv := &configurableAXServer{}
			tc.configure(srv)
			target := startFakeAXGRPC(t, srv)

			snap := listAXScope(t.Context(), newAXDialer(), target)
			if !snap.OK || snap.Error != "" {
				t.Fatalf("listAXScope(%s) = {OK:%v, Error:%q}, want {OK:true, Error:\"\"}", tc.name, snap.OK, snap.Error)
			}
			tc.verify(t, snap)
		})
	}
}

func TestAXListScopeConcurrentRPCs(t *testing.T) {
	const rpcDelay = 25 * time.Millisecond

	var inFlight atomic.Int32
	var peakInFlight atomic.Int32
	recordRPC := func(ctx context.Context) error {
		cur := inFlight.Add(1)
		defer inFlight.Add(-1)
		for {
			prev := peakInFlight.Load()
			if cur <= prev || peakInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		timer := time.NewTimer(rpcDelay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			return nil
		}
	}

	base := &fakeAXServer{}
	srv := &configurableAXServer{
		listTasksFn: func(ctx context.Context, req *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error) {
			if err := recordRPC(ctx); err != nil {
				return nil, err
			}
			return base.ListTasks(ctx, req)
		},
		listWorkspacesFn: func(ctx context.Context, req *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
			if err := recordRPC(ctx); err != nil {
				return nil, err
			}
			return base.ListWorkspaces(ctx, req)
		},
		listModelsFn: func(ctx context.Context, req *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
			if err := recordRPC(ctx); err != nil {
				return nil, err
			}
			return base.ListModels(ctx, req)
		},
		listGatewaysFn: func(ctx context.Context, req *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
			if err := recordRPC(ctx); err != nil {
				return nil, err
			}
			return base.ListGateways(ctx, req)
		},
	}

	target := startFakeAXGRPC(t, srv)
	app := NewApp()

	start := time.Now()
	snap := app.AXListScope(target)
	elapsed := time.Since(start)

	if !snap.OK || snap.Error != "" {
		t.Fatalf("app.AXListScope(%+v) = {OK:%v, Error:%q}, want OK", target, snap.OK, snap.Error)
	}
	if len(snap.Tasks) != 1 || len(snap.Workspaces) != 1 || len(snap.Models) != 1 || len(snap.Gateways) != 1 {
		t.Fatalf("app.AXListScope(%+v) counts = %d/%d/%d/%d, want 1/1/1/1", target, len(snap.Tasks), len(snap.Workspaces), len(snap.Models), len(snap.Gateways))
	}
	if got := peakInFlight.Load(); got != 4 {
		t.Fatalf("peakInFlight = %d, want 4 (all four list RPCs must overlap in flight)", got)
	}
	if maxAllowed := 60 * time.Millisecond; elapsed >= maxAllowed {
		t.Fatalf("app.AXListScope(%+v) elapsed = %v, want < %v (4x single RPC delay is %v)", target, elapsed, maxAllowed, 4*rpcDelay)
	}
}

func TestAXGetManifest(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	srv := grpc.NewServer()
	v1alpha1.RegisterAXServer(srv, &fakeAXServer{})
	go func() { _ = srv.Serve(lis) }()
	defer srv.Stop()

	app := NewApp()
	target := AXTarget{ServerURL: lis.Addr().String(), Atespace: "default"}

	cases := []struct {
		kind     string
		name     string
		wantKind string
	}{
		{"task", "triage-1", "kind: Task"},
		{"workspace", "repo-ws", "kind: Workspace"},
		{"model", "gemini-fast", "kind: Model"},
		{"gateway", "gemini-gw", "kind: Gateway"},
	}
	for _, tc := range cases {
		res := app.AXGetManifest(target, tc.kind, tc.name)
		if !res.OK || res.Error != "" {
			t.Fatalf("AXGetManifest(%s, %s) failed: %+v", tc.kind, tc.name, res)
		}
		if !strings.Contains(res.Manifest, "apiVersion: ax.io/v1alpha1") {
			t.Fatalf("AXGetManifest(%s, %s) missing apiVersion:\n%s", tc.kind, tc.name, res.Manifest)
		}
		if !strings.Contains(res.Manifest, tc.wantKind) {
			t.Fatalf("AXGetManifest(%s, %s) missing %q:\n%s", tc.kind, tc.name, tc.wantKind, res.Manifest)
		}
		if !strings.Contains(res.Manifest, "name: "+tc.name) {
			t.Fatalf("AXGetManifest(%s, %s) missing name:\n%s", tc.kind, tc.name, res.Manifest)
		}
	}

	if res := app.AXGetManifest(target, "task", ""); res.OK || res.Error == "" {
		t.Fatalf("expected error for empty name, got %+v", res)
	}
	if res := app.AXGetManifest(target, "unknown", "foo"); res.OK || res.Error == "" {
		t.Fatalf("expected error for unsupported kind, got %+v", res)
	}
	if res := app.AXGetManifest(target, "task", "missing"); res.OK || !strings.Contains(res.Error, "not found") {
		t.Fatalf("expected not found error for missing task, got %+v", res)
	}
}

func TestSummarizeTaskParity(t *testing.T) {
	created := time.Date(2026, 11, 1, 12, 30, 0, 123000000, time.UTC)
	updated := time.Date(2026, 11, 1, 12, 31, 0, 0, time.UTC)

	cfgTargets, err := structpb.NewStruct(map[string]any{
		"targets": []any{" worker-1 ", "", "worker-2"},
		"model":   "gemini-2.5-pro",
	})
	if err != nil {
		t.Fatalf("NewStruct: %v", err)
	}

	task := &v1alpha1.Task{
		Metadata: &v1alpha1.ObjectMeta{
			Name:       "router-task",
			Atespace:   "prod",
			CreateTime: timestamppb.New(created),
		},
		Spec: &v1alpha1.TaskSpec{
			Workspace: &v1alpha1.WorkspaceRef{Name: "billing-ws"},
			Profile: &v1alpha1.Profile{
				Image: "ghcr.io/rakyll/ax-images/gemini@sha256:abc123",
				Resources: &v1alpha1.ResourcesSpec{
					Limits: &v1alpha1.ResourceList{Cpu: "4", Memory: "8Gi"},
				},
				AteTemplate: &v1alpha1.ObjectRef{Name: "profile-tpl"},
			},
			Commands: []string{"/bin/agent", "--serve"},
			Env: []*v1alpha1.EnvVar{
				{Name: "LOG_LEVEL", Value: "debug"},
				{Name: "AX_TARGETS", Value: "ignored-when-config-targets-set"},
			},
			Debug:   true,
			Goal:    &v1alpha1.Goal{Text: "Route billing alerts"},
			Gateway: &v1alpha1.GatewayRef{Name: "gemini-gw"},
			Config:  cfgTargets,
		},
		Status: &v1alpha1.TaskStatus{
			State:        v1alpha1.TaskState_TASK_STATE_RUNNING,
			Actor:        "actor-router",
			ActorUid:     "uid-123",
			AteTemplate:  &v1alpha1.ObjectRef{Name: "status-tpl"},
			ResolvedArgv: []string{"/bin/agent", "--serve", "--resolved"},
			Conditions: []*v1alpha1.Condition{{
				Type:       "Ready",
				Status:     "True",
				Reason:     "TaskRunning",
				Message:    "Running",
				UpdateTime: timestamppb.New(updated),
			}},
		},
	}

	got := summarizeTask(task)
	if got.Workspace != "billing-ws" ||
		got.Image != "ghcr.io/rakyll/ax-images/gemini@sha256:abc123" ||
		got.CPU != "4" ||
		got.Memory != "8Gi" ||
		!got.Debug ||
		got.CreateTime != "2026-11-01T12:30:00.123Z" ||
		got.ActorUID != "uid-123" ||
		got.AteActorTemplate != "status-tpl" ||
		got.Goal != "Route billing alerts" ||
		got.Gateway != "gemini-gw" ||
		got.Model != "gemini-2.5-pro" {
		t.Fatalf("unexpected task scalar fields: %+v", got)
	}
	if !reflect.DeepEqual(got.Command, []string{"/bin/agent", "--serve"}) {
		t.Fatalf("Command = %v", got.Command)
	}
	if !reflect.DeepEqual(got.ResolvedArgv, []string{"/bin/agent", "--serve", "--resolved"}) {
		t.Fatalf("ResolvedArgv = %v", got.ResolvedArgv)
	}
	if !reflect.DeepEqual(got.Targets, []string{"worker-1", "worker-2"}) {
		t.Fatalf("Targets = %v, want [worker-1 worker-2]", got.Targets)
	}
	if !reflect.DeepEqual(got.Env, []AXEnvVar{
		{Name: "LOG_LEVEL", Value: "debug"},
		{Name: "AX_TARGETS", Value: "ignored-when-config-targets-set"},
	}) {
		t.Fatalf("Env = %+v", got.Env)
	}
	if !reflect.DeepEqual(got.Conditions, []AXCondition{{
		Type:       "Ready",
		Status:     "True",
		Reason:     "TaskRunning",
		Message:    "Running",
		UpdateTime: "2026-11-01T12:31:00Z",
	}}) {
		t.Fatalf("Conditions = %+v", got.Conditions)
	}

	// Edge case: subAgents fallback + profile AteTemplate fallback.
	cfgSub, _ := structpb.NewStruct(map[string]any{
		"subAgents": []any{"sub-a", " sub-b "},
		"model":     123, // non-string model must be ignored
	})
	subTask := summarizeTask(&v1alpha1.Task{
		Metadata: &v1alpha1.ObjectMeta{Name: "sub-task", Atespace: "default"},
		Spec: &v1alpha1.TaskSpec{
			Profile: &v1alpha1.Profile{AteTemplate: &v1alpha1.ObjectRef{Name: "profile-only-tpl"}},
			Config:  cfgSub,
		},
	})
	if !reflect.DeepEqual(subTask.Targets, []string{"sub-a", "sub-b"}) {
		t.Fatalf("subAgents fallback Targets = %v", subTask.Targets)
	}
	if subTask.Model != "" {
		t.Fatalf("non-string config.model = %q, want empty", subTask.Model)
	}
	if subTask.AteActorTemplate != "profile-only-tpl" {
		t.Fatalf("AteActorTemplate = %q, want profile-only-tpl", subTask.AteActorTemplate)
	}

	// Edge case: AX_TARGETS and DGEM_TARGETS env fallbacks.
	envAX := summarizeTask(&v1alpha1.Task{
		Metadata: &v1alpha1.ObjectMeta{Name: "env-ax", Atespace: "default"},
		Spec: &v1alpha1.TaskSpec{
			Env: []*v1alpha1.EnvVar{{Name: "AX_TARGETS", Value: " alpha , , beta "}},
		},
	})
	if !reflect.DeepEqual(envAX.Targets, []string{"alpha", "beta"}) {
		t.Fatalf("AX_TARGETS fallback = %v", envAX.Targets)
	}

	envDGEM := summarizeTask(&v1alpha1.Task{
		Metadata: &v1alpha1.ObjectMeta{Name: "env-dgem", Atespace: "default"},
		Spec: &v1alpha1.TaskSpec{
			Env: []*v1alpha1.EnvVar{{Name: "DGEM_TARGETS", Value: "specialist-1,specialist-2"}},
		},
	})
	if !reflect.DeepEqual(envDGEM.Targets, []string{"specialist-1", "specialist-2"}) {
		t.Fatalf("DGEM_TARGETS fallback = %v", envDGEM.Targets)
	}
}

func TestSummarizeWorkspaceParity(t *testing.T) {
	ws := &v1alpha1.Workspace{
		Metadata: &v1alpha1.ObjectMeta{Name: "demo-ws", Atespace: "default"},
		Spec: &v1alpha1.WorkspaceSpec{
			Setup: &v1alpha1.WorkspaceSetup{
				Git: []*v1alpha1.GitRepo{
					{Name: "origin", Repo: "https://example.com/a.git", Ref: "release-1"},
					{Name: "default-branch", Repo: "https://example.com/b.git"},
				},
				Files: []*v1alpha1.File{
					{Path: "AGENTS.md", Content: "rules"},
					{Path: "src/config.yaml", Content: "k: v"},
				},
				Commands: []string{"npm ci", "go test ./..."},
			},
			Mcp: &v1alpha1.MCPConfig{
				Servers: []*v1alpha1.MCPServer{
					{Name: "remote", Endpoint: "https://mcp.example.com"},
					{Name: "stdio", Command: "npx", Args: []string{"-y", "@mcp/fs", "/workspace"}},
				},
				Registries: []*v1alpha1.MCPRegistry{
					{Servers: []*v1alpha1.MCPServer{{Name: "reg-server-1"}}},
				},
			},
		},
		Status: &v1alpha1.WorkspaceStatus{Phase: "Ready"},
	}

	got := summarizeWorkspace(ws)
	if got.GitRepos != 2 || got.MCPCount != 3 || got.Phase != "Ready" {
		t.Fatalf("unexpected workspace summary counts: %+v", got)
	}
	wantRepos := []AXGitRepo{
		{Name: "origin", Repo: "https://example.com/a.git", Branch: "release-1"},
		{Name: "default-branch", Repo: "https://example.com/b.git", Branch: "main"},
	}
	if !reflect.DeepEqual(got.Repos, wantRepos) {
		t.Fatalf("Repos = %+v, want %+v", got.Repos, wantRepos)
	}
	wantMCP := []AXMCPServer{
		{Name: "remote", Endpoint: "https://mcp.example.com"},
		{Name: "stdio", Endpoint: "npx -y @mcp/fs /workspace"},
	}
	if !reflect.DeepEqual(got.MCPServers, wantMCP) {
		t.Fatalf("MCPServers = %+v, want %+v", got.MCPServers, wantMCP)
	}
	if !reflect.DeepEqual(got.Files, []string{"AGENTS.md", "src/config.yaml"}) {
		t.Fatalf("Files = %v", got.Files)
	}
	if !reflect.DeepEqual(got.SetupCommands, []string{"npm ci", "go test ./..."}) {
		t.Fatalf("SetupCommands = %v", got.SetupCommands)
	}
}

type benchAXServer struct {
	v1alpha1.UnimplementedAXServer
	tasks      []*v1alpha1.Task
	workspaces []*v1alpha1.Workspace
	models     []*v1alpha1.Model
	gateways   []*v1alpha1.Gateway
}

func newBenchAXServer70() *benchAXServer {
	created := timestamppb.New(time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC))
	s := &benchAXServer{
		tasks:      make([]*v1alpha1.Task, 50),
		workspaces: make([]*v1alpha1.Workspace, 10),
		models:     make([]*v1alpha1.Model, 5),
		gateways:   make([]*v1alpha1.Gateway, 5),
	}
	for i := range s.tasks {
		cfg, _ := structpb.NewStruct(map[string]any{
			"model":   fmt.Sprintf("gemini-model-%d", i%5),
			"targets": []any{"worker-a", "worker-b"},
		})
		s.tasks[i] = &v1alpha1.Task{
			Metadata: &v1alpha1.ObjectMeta{
				Name:       fmt.Sprintf("task-%02d", i),
				Atespace:   "default",
				CreateTime: created,
			},
			Spec: &v1alpha1.TaskSpec{
				Profile: &v1alpha1.Profile{
					Image: "ghcr.io/rakyll/ax-images/gemini@sha256:e3d8d95",
					Resources: &v1alpha1.ResourcesSpec{
						Limits: &v1alpha1.ResourceList{Cpu: "2", Memory: "4Gi"},
					},
					AteTemplate: &v1alpha1.ObjectRef{Name: "ax-template-default"},
				},
				Commands:  []string{"/usr/local/bin/agent", "--mode", "serve"},
				Env:       []*v1alpha1.EnvVar{{Name: "LOG_LEVEL", Value: "info"}, {Name: "AX_ROLE", Value: "worker"}},
				Workspace: &v1alpha1.WorkspaceRef{Name: fmt.Sprintf("ws-%02d", i%10)},
				Gateway:   &v1alpha1.GatewayRef{Name: fmt.Sprintf("gw-%02d", i%5)},
				Goal:      &v1alpha1.Goal{Text: fmt.Sprintf("Analyze and remediate incident %02d in /workspace", i)},
				Config:    cfg,
				Debug:     i%2 == 0,
			},
			Status: &v1alpha1.TaskStatus{
				State:        v1alpha1.TaskState_TASK_STATE_RUNNING,
				Actor:        fmt.Sprintf("actor-%02d", i),
				ActorUid:     fmt.Sprintf("uid-actor-%02d", i),
				AteTemplate:  &v1alpha1.ObjectRef{Name: "ax-template-resolved"},
				ResolvedArgv: []string{"/usr/local/bin/agent", "--mode", "serve"},
				Conditions: []*v1alpha1.Condition{
					{Type: "WorkspaceReady", Status: "True", Reason: "SetupComplete", Message: "Workspace mounted at /workspace", UpdateTime: created},
					{Type: "Ready", Status: "True", Reason: "TaskRunning", Message: "Task sandbox is running", UpdateTime: created},
				},
			},
		}
	}
	for i := range s.workspaces {
		s.workspaces[i] = &v1alpha1.Workspace{
			Metadata: &v1alpha1.ObjectMeta{Name: fmt.Sprintf("ws-%02d", i), Atespace: "default"},
			Spec: &v1alpha1.WorkspaceSpec{
				Setup: &v1alpha1.WorkspaceSetup{
					Git: []*v1alpha1.GitRepo{
						{Name: "origin", Repo: fmt.Sprintf("https://github.com/example/repo-%02d.git", i), Ref: "main"},
					},
					Files: []*v1alpha1.File{
						{Path: "AGENTS.md", Content: "# Agent guidelines\n"},
						{Path: "README.md", Content: "# Workspace\n"},
					},
					Commands: []string{"npm ci", "go mod download"},
				},
				Mcp: &v1alpha1.MCPConfig{
					Servers: []*v1alpha1.MCPServer{
						{Name: "docs", Endpoint: "https://mcp.example.com/docs"},
						{Name: "local-fs", Command: "npx", Args: []string{"-y", "@modelcontextprotocol/server-filesystem", "/workspace"}},
					},
				},
			},
			Status: &v1alpha1.WorkspaceStatus{Phase: "Ready"},
		}
	}
	for i := range s.models {
		s.models[i] = &v1alpha1.Model{
			Metadata: &v1alpha1.ObjectMeta{Name: fmt.Sprintf("gemini-model-%d", i), Atespace: "default"},
			Spec: &v1alpha1.ModelSpec{
				Provider:  "google",
				Model:     fmt.Sprintf("gemini-2.5-pro-%d", i),
				SecretKey: &v1alpha1.SecretKeyRef{Name: "gemini-key", Key: "api-key"},
			},
		}
	}
	for i := range s.gateways {
		s.gateways[i] = &v1alpha1.Gateway{
			Metadata: &v1alpha1.ObjectMeta{Name: fmt.Sprintf("gw-%02d", i), Atespace: "default"},
			Spec: &v1alpha1.GatewaySpec{
				Egress: []*ateapipb.EgressRule{{
					Https: &ateapipb.HttpsRule{
						Hostnames: []string{"generativelanguage.googleapis.com", fmt.Sprintf("api-%02d.example.com", i)},
						Effects: &ateapipb.HttpRuleEffects{
							ReplaceHeaders: []*ateapipb.CredentialHeader{{
								Header:        "x-goog-api-key",
								CredentialUri: fmt.Sprintf("ate-secret://k8s.io/default/ax-system/gemini-key-%d/api-key", i),
							}},
						},
					},
				}},
			},
		}
	}
	return s
}

func (b *benchAXServer) ListTasks(_ context.Context, _ *v1alpha1.ListTasksRequest) (*v1alpha1.ListTasksResponse, error) {
	return &v1alpha1.ListTasksResponse{Tasks: b.tasks}, nil
}

func (b *benchAXServer) ListWorkspaces(_ context.Context, _ *v1alpha1.ListWorkspacesRequest) (*v1alpha1.ListWorkspacesResponse, error) {
	return &v1alpha1.ListWorkspacesResponse{Workspaces: b.workspaces}, nil
}

func (b *benchAXServer) ListModels(_ context.Context, _ *v1alpha1.ListModelsRequest) (*v1alpha1.ListModelsResponse, error) {
	return &v1alpha1.ListModelsResponse{Models: b.models}, nil
}

func (b *benchAXServer) ListGateways(_ context.Context, _ *v1alpha1.ListGatewaysRequest) (*v1alpha1.ListGatewaysResponse, error) {
	return &v1alpha1.ListGatewaysResponse{Gateways: b.gateways}, nil
}

func BenchmarkAXListScope70Resources(b *testing.B) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		b.Fatalf("net.Listen: %v", err)
	}
	srv := grpc.NewServer()
	v1alpha1.RegisterAXServer(srv, newBenchAXServer70())
	go func() { _ = srv.Serve(lis) }()
	defer srv.Stop()

	dialer := newAXDialer()
	target := AXTarget{ServerURL: lis.Addr().String(), Atespace: "default"}
	ctx := context.Background()

	// Warm up and measure serialized Wails IPC JSON payload size.
	warm := listAXScope(ctx, dialer, target)
	if !warm.OK || len(warm.Tasks) != 50 || len(warm.Workspaces) != 10 || len(warm.Models) != 5 || len(warm.Gateways) != 5 {
		b.Fatalf("unexpected warm snapshot: ok=%v tasks=%d ws=%d models=%d gw=%d err=%s",
			warm.OK, len(warm.Tasks), len(warm.Workspaces), len(warm.Models), len(warm.Gateways), warm.Error)
	}
	payload, err := json.Marshal(warm)
	if err != nil {
		b.Fatalf("json.Marshal(snapshot): %v", err)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		snap := listAXScope(ctx, dialer, target)
		if !snap.OK {
			b.Fatalf("listAXScope failed: %s", snap.Error)
		}
	}
	b.StopTimer()
	b.ReportMetric(float64(len(payload)), "json-bytes/op")
}
