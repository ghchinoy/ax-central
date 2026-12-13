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
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/ax/pkg/apis/v1alpha1"
	ateapipb "go.ate.dev/substrate/api/ateapi/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/connectivity"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"gopkg.in/yaml.v3"
)

const (
	grpcDialTimeout = 12 * time.Second
	grpcCallTimeout = 15 * time.Second
)

// AXTarget selects the AX server and atespace for direct gRPC calls.
type AXTarget struct {
	ServerURL  string `json:"serverUrl,omitempty"`
	Context    string `json:"context,omitempty"`
	Namespace  string `json:"namespace,omitempty"`
	Atespace   string `json:"atespace,omitempty"`
	Kubeconfig string `json:"kubeconfig,omitempty"`
}

// AXEnvVar is a single environment variable name/value pair on a Task.
type AXEnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// AXCondition is a serialized status condition on a Task.
type AXCondition struct {
	Type       string `json:"type"`
	Status     string `json:"status"`
	Reason     string `json:"reason"`
	Message    string `json:"message"`
	UpdateTime string `json:"updateTime,omitempty"`
}

// AXTaskItem is a serialized Task returned by AXListScope.
type AXTaskItem struct {
	Name             string        `json:"name"`
	Atespace         string        `json:"atespace"`
	State            string        `json:"state"`
	Actor            string        `json:"actor,omitempty"`
	Age              string        `json:"age"`
	Workspace        string        `json:"workspace,omitempty"`
	Image            string        `json:"image,omitempty"`
	Command          []string      `json:"command,omitempty"`
	Env              []AXEnvVar    `json:"env,omitempty"`
	Targets          []string      `json:"targets,omitempty"`
	CPU              string        `json:"cpu,omitempty"`
	Memory           string        `json:"memory,omitempty"`
	Debug            bool          `json:"debug"`
	CreateTime       string        `json:"createTime,omitempty"`
	ActorUID         string        `json:"actorUid,omitempty"`
	AteActorTemplate string        `json:"ateActorTemplate,omitempty"`
	ResolvedArgv     []string      `json:"resolvedArgv,omitempty"`
	Goal             string        `json:"goal,omitempty"`
	Gateway          string        `json:"gateway,omitempty"`
	Model            string        `json:"model,omitempty"`
	Conditions       []AXCondition `json:"conditions,omitempty"`
	Manifest         string        `json:"manifest,omitempty"`
}

// AXGitRepo describes a Git repository configured on a Workspace.
type AXGitRepo struct {
	Name   string `json:"name"`
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
}

// AXMCPServer describes an MCP server configured on a Workspace.
type AXMCPServer struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
}

// AXWorkspaceItem is a serialized Workspace returned by AXListScope.
type AXWorkspaceItem struct {
	Name          string        `json:"name"`
	Atespace      string        `json:"atespace"`
	Phase         string        `json:"phase"`
	GitRepos      int           `json:"gitRepos"`
	MCPCount      int           `json:"mcpCount"`
	Repos         []AXGitRepo   `json:"repos,omitempty"`
	MCPServers    []AXMCPServer `json:"mcpServers,omitempty"`
	Files         []string      `json:"files,omitempty"`
	SetupCommands []string      `json:"setupCommands,omitempty"`
	Manifest      string        `json:"manifest,omitempty"`
}

// AXModelItem is a serialized Model returned by AXListScope.
type AXModelItem struct {
	Name       string `json:"name"`
	Atespace   string `json:"atespace"`
	Provider   string `json:"provider"`
	ModelID    string `json:"modelId"`
	SecretName string `json:"secretName,omitempty"`
	SecretKey  string `json:"secretKey,omitempty"`
	Manifest   string `json:"manifest,omitempty"`
}

// AXGatewaySecretRef identifies a Kubernetes credential Secret referenced by a Gateway rule.
type AXGatewaySecretRef struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Key       string `json:"key"`
	URI       string `json:"uri"`
}

// AXGatewayRule summarizes one outbound allowlist rule on a Gateway.
type AXGatewayRule struct {
	Kind      string   `json:"kind"` // "http" | "https" | "tlsPassthrough"
	Hosts     []string `json:"hosts"`
	Headers   []string `json:"headers,omitempty"`
	SecretURI string   `json:"secretUri,omitempty"`
}

// AXGatewayItem is a serialized Gateway returned by AXListScope.
type AXGatewayItem struct {
	Name       string               `json:"name"`
	Atespace   string               `json:"atespace"`
	Hosts      []string             `json:"hosts"`
	Rules      []AXGatewayRule      `json:"rules"`
	SecretRefs []AXGatewaySecretRef `json:"secretRefs,omitempty"`
	Manifest   string               `json:"manifest,omitempty"`
}

// AXManifestResult is the outcome of AXGetManifest.
type AXManifestResult struct {
	OK       bool   `json:"ok"`
	Manifest string `json:"manifest,omitempty"`
	Error    string `json:"error,omitempty"`
}

// AXListSnapshot bundles all resources in an atespace fetched over direct gRPC.
type AXListSnapshot struct {
	OK         bool              `json:"ok"`
	Error      string            `json:"error,omitempty"`
	Tasks      []AXTaskItem      `json:"tasks"`
	Workspaces []AXWorkspaceItem `json:"workspaces"`
	Models     []AXModelItem     `json:"models"`
	Gateways   []AXGatewayItem   `json:"gateways"`
}

// AXActionRequest describes a direct gRPC lifecycle or delete RPC.
type AXActionRequest struct {
	Target AXTarget `json:"target"`
	Kind   string   `json:"kind"`   // "task" | "workspace" | "model" | "gateway"
	Action string   `json:"action"` // "resume" | "suspend" | "delete"
	Name   string   `json:"name"`
}

// AXActionResult is the outcome of AXMutate.
type AXActionResult struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type pooledConn struct {
	client    v1alpha1.AXClient
	conn      *grpc.ClientConn
	cleanup   func()
	closeOnce sync.Once
}

func (p *pooledConn) close() {
	if p == nil {
		return
	}
	p.closeOnce.Do(func() {
		if p.conn != nil {
			_ = p.conn.Close()
		}
		if p.cleanup != nil {
			p.cleanup()
		}
	})
}

type inflightDial struct {
	done chan struct{}
	pc   *pooledConn
	err  error
}

// axDialer pools one *grpc.ClientConn per normalized target key and deduplicates
// concurrent cache-miss dials via an in-package singleflight waiter.
type axDialer struct {
	mu         sync.RWMutex
	conns      map[string]*pooledConn
	inFlight   map[string]*inflightDial
	closed     bool
	baseCtx    context.Context
	baseCancel context.CancelFunc
	dialFn     func(ctx context.Context, srvURL string, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, func(), error)
}

func newAXDialer() *axDialer {
	baseCtx, baseCancel := context.WithCancel(context.Background())
	return &axDialer{
		conns:      make(map[string]*pooledConn),
		inFlight:   make(map[string]*inflightDial),
		baseCtx:    baseCtx,
		baseCancel: baseCancel,
		dialFn:     dialAX,
	}
}

func normalizeServerURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
		return "http://" + s
	}
	return s
}

func targetKey(srvURL string, target AXTarget) string {
	if srvURL != "" {
		return srvURL
	}
	return strings.TrimSpace(target.Context) + "|" + strings.TrimSpace(target.Namespace) + "|" + strings.TrimSpace(target.Kubeconfig)
}

func (d *axDialer) dial(ctx context.Context, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, error) {
	srvURL := normalizeServerURL(target.ServerURL)
	key := targetKey(srvURL, target)

	// Fast path: read-lock lookup for an existing healthy pooled connection.
	d.mu.RLock()
	if d.closed {
		d.mu.RUnlock()
		return nil, nil, errors.New("ax dialer closed")
	}
	pc := d.conns[key]
	d.mu.RUnlock()
	if pc != nil && pc.conn.GetState() != connectivity.Shutdown {
		return pc.client, pc.conn, nil
	}

	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}

	// Slow path: re-check pool, join any in-flight dial, or start one without
	// holding d.mu across network I/O.
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return nil, nil, errors.New("ax dialer closed")
	}
	var stale *pooledConn
	if existing := d.conns[key]; existing != nil {
		if existing.conn.GetState() != connectivity.Shutdown {
			d.mu.Unlock()
			return existing.client, existing.conn, nil
		}
		stale = existing
		delete(d.conns, key)
	}

	call, waiting := d.inFlight[key]
	if !waiting {
		call = &inflightDial{done: make(chan struct{})}
		d.inFlight[key] = call
		dialFn := d.dialFn
		if dialFn == nil {
			dialFn = dialAX
		}
		baseCtx := d.baseCtx
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		go d.runDial(baseCtx, dialFn, key, srvURL, target, call)
	}
	d.mu.Unlock()

	if stale != nil {
		stale.close()
	}

	select {
	case <-call.done:
		if call.err != nil {
			return nil, nil, call.err
		}
		return call.pc.client, call.pc.conn, nil
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
}

func (d *axDialer) runDial(
	baseCtx context.Context,
	dialFn func(ctx context.Context, srvURL string, target AXTarget) (v1alpha1.AXClient, *grpc.ClientConn, func(), error),
	key, srvURL string,
	target AXTarget,
	call *inflightDial,
) {
	dialCtx, cancel := context.WithTimeout(baseCtx, grpcDialTimeout)
	defer cancel()

	client, conn, cleanup, err := dialFn(dialCtx, srvURL, target)

	var pc *pooledConn
	var toClose *pooledConn
	if err == nil {
		pc = &pooledConn{client: client, conn: conn, cleanup: cleanup}
	}

	d.mu.Lock()
	delete(d.inFlight, key)
	if err == nil {
		if d.closed {
			toClose = pc
			pc = nil
			err = errors.New("ax dialer closed")
		} else {
			if old := d.conns[key]; old != nil {
				toClose = old
			}
			d.conns[key] = pc
		}
	}
	call.pc = pc
	call.err = err
	close(call.done)
	d.mu.Unlock()

	if toClose != nil {
		toClose.close()
	}
}

// invalidate evicts and closes the pooled connection for key only if it still
// points to conn, avoiding eviction of a newer replacement connection.
func (d *axDialer) invalidate(key string, conn *grpc.ClientConn) {
	if conn == nil {
		return
	}
	d.mu.Lock()
	var evicted *pooledConn
	if cur := d.conns[key]; cur != nil && cur.conn == conn {
		evicted = cur
		delete(d.conns, key)
	}
	d.mu.Unlock()
	if evicted != nil {
		evicted.close()
	}
}

// Close drains the connection pool, cancels any in-flight dials, and closes every
// pooled *grpc.ClientConn.
func (d *axDialer) Close() {
	d.mu.Lock()
	d.closed = true
	toClose := make([]*pooledConn, 0, len(d.conns))
	for k, pc := range d.conns {
		toClose = append(toClose, pc)
		delete(d.conns, k)
	}
	cancel := d.baseCancel
	d.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	for _, pc := range toClose {
		pc.close()
	}
}

func shouldInvalidateConn(conn *grpc.ClientConn, err error) bool {
	if conn != nil && conn.GetState() == connectivity.Shutdown {
		return true
	}
	return err != nil && status.Code(err) == codes.Unavailable
}

var protoToYAMLCalls atomic.Int64

func protoToYAML(msg proto.Message) string {
	protoToYAMLCalls.Add(1)
	raw, err := protojson.MarshalOptions{UseProtoNames: false, EmitUnpopulated: false}.Marshal(msg)
	if err != nil {
		return ""
	}
	var generic any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return string(raw)
	}
	out, err := yaml.Marshal(generic)
	if err != nil {
		return string(raw)
	}
	return string(out)
}

func structValueToString(v *structpb.Value) string {
	if v == nil {
		return ""
	}
	switch k := v.Kind.(type) {
	case *structpb.Value_StringValue:
		return k.StringValue
	case *structpb.Value_NumberValue:
		return strconv.FormatFloat(k.NumberValue, 'f', -1, 64)
	case *structpb.Value_BoolValue:
		return strconv.FormatBool(k.BoolValue)
	default:
		return ""
	}
}

func summarizeTask(t *v1alpha1.Task) AXTaskItem {
	meta := t.GetMetadata()
	spec := t.GetSpec()
	status := t.GetStatus()
	profile := spec.GetProfile()
	limits := profile.GetResources().GetLimits()

	var created time.Time
	var createTime string
	if ts := meta.GetCreateTime(); ts != nil {
		created = ts.AsTime()
		createTime = created.UTC().Format(time.RFC3339Nano)
	}

	rawEnv := spec.GetEnv()
	var env []AXEnvVar
	if len(rawEnv) > 0 {
		env = make([]AXEnvVar, 0, len(rawEnv))
		for _, e := range rawEnv {
			env = append(env, AXEnvVar{
				Name:  e.GetName(),
				Value: e.GetValue(),
			})
		}
	}

	var targets []string
	var model string
	if cfg := spec.GetConfig(); cfg != nil {
		fields := cfg.GetFields()
		rawTargets := fields["targets"]
		if rawTargets == nil {
			rawTargets = fields["subAgents"]
		} else if _, isNull := rawTargets.Kind.(*structpb.Value_NullValue); isNull {
			rawTargets = fields["subAgents"]
		}
		if lv := rawTargets.GetListValue(); lv != nil {
			for _, elem := range lv.GetValues() {
				if s := strings.TrimSpace(structValueToString(elem)); s != "" {
					targets = append(targets, s)
				}
			}
		}
		if mv, ok := fields["model"]; ok {
			if sv, ok := mv.Kind.(*structpb.Value_StringValue); ok {
				model = sv.StringValue
			}
		}
	}
	if len(targets) == 0 {
		for _, e := range env {
			if e.Name == "AX_TARGETS" || e.Name == "DGEM_TARGETS" {
				if e.Value != "" {
					for part := range strings.SplitSeq(e.Value, ",") {
						if s := strings.TrimSpace(part); s != "" {
							targets = append(targets, s)
						}
					}
				}
				break
			}
		}
	}

	ateTemplate := status.GetAteTemplate().GetName()
	if ateTemplate == "" {
		ateTemplate = profile.GetAteTemplate().GetName()
	}

	rawConds := status.GetConditions()
	var conditions []AXCondition
	if len(rawConds) > 0 {
		conditions = make([]AXCondition, 0, len(rawConds))
		for _, c := range rawConds {
			cond := AXCondition{
				Type:    c.GetType(),
				Status:  c.GetStatus(),
				Reason:  c.GetReason(),
				Message: c.GetMessage(),
			}
			if ut := c.GetUpdateTime(); ut != nil {
				cond.UpdateTime = ut.AsTime().UTC().Format(time.RFC3339Nano)
			}
			conditions = append(conditions, cond)
		}
	}

	return AXTaskItem{
		Name:             meta.GetName(),
		Atespace:         meta.GetAtespace(),
		State:            status.GetState().String(),
		Actor:            status.GetActor(),
		Age:              formatAge(created),
		Workspace:        spec.GetWorkspace().GetName(),
		Image:            profile.GetImage(),
		Command:          spec.GetCommands(),
		Env:              env,
		Targets:          targets,
		CPU:              limits.GetCpu(),
		Memory:           limits.GetMemory(),
		Debug:            spec.GetDebug(),
		CreateTime:       createTime,
		ActorUID:         status.GetActorUid(),
		AteActorTemplate: ateTemplate,
		ResolvedArgv:     status.GetResolvedArgv(),
		Goal:             spec.GetGoal().GetText(),
		Gateway:          spec.GetGateway().GetName(),
		Model:            model,
		Conditions:       conditions,
	}
}

func summarizeWorkspace(w *v1alpha1.Workspace) AXWorkspaceItem {
	meta := w.GetMetadata()
	spec := w.GetSpec()
	setup := spec.GetSetup()

	rawGit := setup.GetGit()
	var repos []AXGitRepo
	if len(rawGit) > 0 {
		repos = make([]AXGitRepo, 0, len(rawGit))
		for _, g := range rawGit {
			branch := g.GetRef()
			if branch == "" {
				branch = "main"
			}
			repos = append(repos, AXGitRepo{
				Name:   g.GetName(),
				Repo:   g.GetRepo(),
				Branch: branch,
			})
		}
	}

	rawMCP := spec.GetMcp().GetServers()
	mcpCount := len(rawMCP)
	for _, reg := range spec.GetMcp().GetRegistries() {
		mcpCount += len(reg.GetServers())
	}
	var mcpServers []AXMCPServer
	if len(rawMCP) > 0 {
		mcpServers = make([]AXMCPServer, 0, len(rawMCP))
		for _, s := range rawMCP {
			endpoint := s.GetEndpoint()
			if endpoint == "" && s.GetCommand() != "" {
				args := s.GetArgs()
				parts := make([]string, 0, 1+len(args))
				parts = append(parts, s.GetCommand())
				parts = append(parts, args...)
				endpoint = strings.Join(parts, " ")
			}
			mcpServers = append(mcpServers, AXMCPServer{
				Name:     s.GetName(),
				Endpoint: endpoint,
			})
		}
	}

	rawFiles := setup.GetFiles()
	var files []string
	if len(rawFiles) > 0 {
		files = make([]string, 0, len(rawFiles))
		for _, f := range rawFiles {
			files = append(files, f.GetPath())
		}
	}

	return AXWorkspaceItem{
		Name:          meta.GetName(),
		Atespace:      meta.GetAtespace(),
		Phase:         w.GetStatus().GetPhase(),
		GitRepos:      len(rawGit),
		MCPCount:      mcpCount,
		Repos:         repos,
		MCPServers:    mcpServers,
		Files:         files,
		SetupCommands: setup.GetCommands(),
	}
}

func formatAge(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	d := time.Since(t)
	if d < 0 {
		d = 0
	}
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%dh", int(d.Hours()))
	default:
		return fmt.Sprintf("%dd", int(d.Hours()/24))
	}
}

var ateSecretURIRe = regexp.MustCompile(`ate-secret://k8s\.io/[^/\s"']+/([^/\s"']+)/([^/\s"']+)/([^/\s"']+)`)

func summarizeGateway(gw *v1alpha1.Gateway, manifestYAML string) AXGatewayItem {
	meta := gw.GetMetadata()
	item := AXGatewayItem{
		Name:     meta.GetName(),
		Atespace: meta.GetAtespace(),
		Hosts:    []string{},
		Rules:    []AXGatewayRule{},
		Manifest: manifestYAML,
	}

	hostSet := map[string]struct{}{}
	secretSeen := map[string]struct{}{}

	addRule := func(kind string, hosts []string, effects *ateapipb.HttpRuleEffects) {
		cleanHosts := make([]string, 0, len(hosts))
		for _, h := range hosts {
			if h == "" {
				continue
			}
			cleanHosts = append(cleanHosts, h)
			hostSet[h] = struct{}{}
		}
		rule := AXGatewayRule{Kind: kind, Hosts: cleanHosts}
		for _, rh := range effects.GetReplaceHeaders() {
			if h := rh.GetHeader(); h != "" {
				rule.Headers = append(rule.Headers, h)
			}
			if uri := rh.GetCredentialUri(); uri != "" {
				if rule.SecretURI == "" {
					rule.SecretURI = uri
				}
				if m := ateSecretURIRe.FindStringSubmatch(uri); m != nil {
					if _, seen := secretSeen[uri]; !seen {
						secretSeen[uri] = struct{}{}
						item.SecretRefs = append(item.SecretRefs, AXGatewaySecretRef{
							Namespace: m[1],
							Name:      m[2],
							Key:       m[3],
							URI:       uri,
						})
					}
				}
			}
		}
		sort.Strings(rule.Headers)
		item.Rules = append(item.Rules, rule)
	}

	for _, r := range gw.GetSpec().GetEgress() {
		if https := r.GetHttps(); https != nil {
			addRule("https", https.GetHostnames(), https.GetEffects())
		}
		if http := r.GetHttp(); http != nil {
			addRule("http", http.GetHostnames(), http.GetEffects())
		}
		if tls := r.GetTlsPassthrough(); tls != nil {
			addRule("tlsPassthrough", tls.GetHostnames(), nil)
		}
	}
	for h := range hostSet {
		item.Hosts = append(item.Hosts, h)
	}
	sort.Strings(item.Hosts)
	return item
}

func listAXScope(ctx context.Context, dialer *axDialer, target AXTarget) AXListSnapshot {
	snap := AXListSnapshot{
		Tasks:      []AXTaskItem{},
		Workspaces: []AXWorkspaceItem{},
		Models:     []AXModelItem{},
		Gateways:   []AXGatewayItem{},
	}
	ates := strings.TrimSpace(target.Atespace)
	if ates == "" {
		ates = "default"
	}

	key := targetKey(normalizeServerURL(target.ServerURL), target)
	c, conn, err := dialer.dial(ctx, target)
	if err != nil {
		snap.Error = err.Error()
		return snap
	}

	callCtx, cancel := context.WithTimeout(ctx, grpcCallTimeout)
	defer cancel()

	tasks := []AXTaskItem{}
	workspaces := []AXWorkspaceItem{}
	models := []AXModelItem{}
	gateways := []AXGatewayItem{}
	var taskErr error

	var wg sync.WaitGroup
	wg.Add(4)

	// Paginated ListTasks
	go func() {
		defer wg.Done()
		var taskToken string
		for {
			resp, err := c.ListTasks(callCtx, &v1alpha1.ListTasksRequest{
				Atespace:  ates,
				PageSize:  200,
				PageToken: taskToken,
			})
			if err != nil {
				if shouldInvalidateConn(conn, err) {
					dialer.invalidate(key, conn)
				}
				taskErr = err
				cancel()
				return
			}
			for _, t := range resp.GetTasks() {
				tasks = append(tasks, summarizeTask(t))
			}
			taskToken = resp.GetNextPageToken()
			if taskToken == "" {
				break
			}
		}
	}()

	// Paginated ListWorkspaces
	go func() {
		defer wg.Done()
		var wsToken string
		for {
			resp, err := c.ListWorkspaces(callCtx, &v1alpha1.ListWorkspacesRequest{
				Atespace:  ates,
				PageSize:  200,
				PageToken: wsToken,
			})
			if err != nil {
				if shouldInvalidateConn(conn, err) {
					dialer.invalidate(key, conn)
				}
				break
			}
			for _, w := range resp.GetWorkspaces() {
				workspaces = append(workspaces, summarizeWorkspace(w))
			}
			wsToken = resp.GetNextPageToken()
			if wsToken == "" {
				break
			}
		}
	}()

	// Paginated ListModels
	go func() {
		defer wg.Done()
		var modelToken string
		for {
			resp, err := c.ListModels(callCtx, &v1alpha1.ListModelsRequest{
				Atespace:  ates,
				PageSize:  200,
				PageToken: modelToken,
			})
			if err != nil {
				if shouldInvalidateConn(conn, err) {
					dialer.invalidate(key, conn)
				}
				break
			}
			for _, m := range resp.GetModels() {
				meta := m.GetMetadata()
				sk := m.GetSpec().GetSecretKey()
				models = append(models, AXModelItem{
					Name:       meta.GetName(),
					Atespace:   meta.GetAtespace(),
					Provider:   m.GetSpec().GetProvider(),
					ModelID:    m.GetSpec().GetModel(),
					SecretName: sk.GetName(),
					SecretKey:  sk.GetKey(),
				})
			}
			modelToken = resp.GetNextPageToken()
			if modelToken == "" {
				break
			}
		}
	}()

	// Paginated ListGateways
	go func() {
		defer wg.Done()
		var gwToken string
		for {
			resp, err := c.ListGateways(callCtx, &v1alpha1.ListGatewaysRequest{
				Atespace:  ates,
				PageSize:  200,
				PageToken: gwToken,
			})
			if err != nil {
				if shouldInvalidateConn(conn, err) {
					dialer.invalidate(key, conn)
				}
				break
			}
			for _, gw := range resp.GetGateways() {
				gateways = append(gateways, summarizeGateway(gw, ""))
			}
			gwToken = resp.GetNextPageToken()
			if gwToken == "" {
				break
			}
		}
	}()

	wg.Wait()

	if taskErr != nil {
		snap.Tasks = tasks
		snap.Error = taskErr.Error()
		return snap
	}

	snap.Tasks = tasks
	snap.Workspaces = workspaces
	snap.Models = models
	snap.Gateways = gateways
	snap.OK = true
	return snap
}

func mutateAXResource(ctx context.Context, dialer *axDialer, req AXActionRequest) AXActionResult {
	ates := strings.TrimSpace(req.Target.Atespace)
	if ates == "" {
		ates = "default"
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return AXActionResult{Error: "resource name is required"}
	}

	key := targetKey(normalizeServerURL(req.Target.ServerURL), req.Target)
	c, conn, err := dialer.dial(ctx, req.Target)
	if err != nil {
		return AXActionResult{Error: err.Error()}
	}

	callCtx, cancel := context.WithTimeout(ctx, grpcCallTimeout)
	defer cancel()

	switch strings.ToLower(strings.TrimSpace(req.Kind)) {
	case "task":
		switch strings.ToLower(strings.TrimSpace(req.Action)) {
		case "resume":
			_, err = c.ResumeTask(callCtx, &v1alpha1.ResumeTaskRequest{Atespace: ates, Name: name})
		case "suspend":
			_, err = c.SuspendTask(callCtx, &v1alpha1.SuspendTaskRequest{Atespace: ates, Name: name})
		case "delete":
			_, err = c.DeleteTask(callCtx, &v1alpha1.DeleteTaskRequest{Atespace: ates, Name: name})
		default:
			return AXActionResult{Error: fmt.Sprintf("unsupported task action %q", req.Action)}
		}
	case "workspace":
		if strings.ToLower(strings.TrimSpace(req.Action)) != "delete" {
			return AXActionResult{Error: fmt.Sprintf("unsupported workspace action %q", req.Action)}
		}
		_, err = c.DeleteWorkspace(callCtx, &v1alpha1.DeleteWorkspaceRequest{Atespace: ates, Name: name})
	case "model":
		if strings.ToLower(strings.TrimSpace(req.Action)) != "delete" {
			return AXActionResult{Error: fmt.Sprintf("unsupported model action %q", req.Action)}
		}
		_, err = c.DeleteModel(callCtx, &v1alpha1.DeleteModelRequest{Atespace: ates, Name: name})
	case "gateway":
		if strings.ToLower(strings.TrimSpace(req.Action)) != "delete" {
			return AXActionResult{Error: fmt.Sprintf("unsupported gateway action %q", req.Action)}
		}
		_, err = c.DeleteGateway(callCtx, &v1alpha1.DeleteGatewayRequest{Atespace: ates, Name: name})
	default:
		return AXActionResult{Error: fmt.Sprintf("unsupported resource kind %q", req.Kind)}
	}

	if err != nil {
		if shouldInvalidateConn(conn, err) {
			dialer.invalidate(key, conn)
		}
		return AXActionResult{Error: err.Error()}
	}
	return AXActionResult{OK: true}
}

func getAXManifest(ctx context.Context, dialer *axDialer, target AXTarget, kind, name string) AXManifestResult {
	ates := strings.TrimSpace(target.Atespace)
	if ates == "" {
		ates = "default"
	}
	resName := strings.TrimSpace(name)
	if resName == "" {
		return AXManifestResult{Error: "resource name is required"}
	}

	key := targetKey(normalizeServerURL(target.ServerURL), target)
	c, conn, err := dialer.dial(ctx, target)
	if err != nil {
		return AXManifestResult{Error: err.Error()}
	}

	callCtx, cancel := context.WithTimeout(ctx, grpcCallTimeout)
	defer cancel()

	var msg proto.Message
	var rpcErr error
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "task":
		var t *v1alpha1.Task
		t, rpcErr = c.GetTask(callCtx, &v1alpha1.GetTaskRequest{Atespace: ates, Name: resName})
		if rpcErr == nil {
			if t.GetApiVersion() == "" {
				t.ApiVersion = "ax.io/v1alpha1"
			}
			if t.GetKind() == "" {
				t.Kind = "Task"
			}
			msg = t
		}
	case "workspace":
		var w *v1alpha1.Workspace
		w, rpcErr = c.GetWorkspace(callCtx, &v1alpha1.GetWorkspaceRequest{Atespace: ates, Name: resName})
		if rpcErr == nil {
			if w.GetApiVersion() == "" {
				w.ApiVersion = "ax.io/v1alpha1"
			}
			if w.GetKind() == "" {
				w.Kind = "Workspace"
			}
			msg = w
		}
	case "model":
		var m *v1alpha1.Model
		m, rpcErr = c.GetModel(callCtx, &v1alpha1.GetModelRequest{Atespace: ates, Name: resName})
		if rpcErr == nil {
			if m.GetApiVersion() == "" {
				m.ApiVersion = "ax.io/v1alpha1"
			}
			if m.GetKind() == "" {
				m.Kind = "Model"
			}
			msg = m
		}
	case "gateway":
		var gw *v1alpha1.Gateway
		gw, rpcErr = c.GetGateway(callCtx, &v1alpha1.GetGatewayRequest{Atespace: ates, Name: resName})
		if rpcErr == nil {
			if gw.GetApiVersion() == "" {
				gw.ApiVersion = "ax.io/v1alpha1"
			}
			if gw.GetKind() == "" {
				gw.Kind = "Gateway"
			}
			msg = gw
		}
	default:
		return AXManifestResult{Error: fmt.Sprintf("unsupported resource kind %q", kind)}
	}

	if rpcErr != nil {
		if shouldInvalidateConn(conn, rpcErr) {
			dialer.invalidate(key, conn)
		}
		return AXManifestResult{Error: rpcErr.Error()}
	}

	return AXManifestResult{
		OK:       true,
		Manifest: protoToYAML(msg),
	}
}
