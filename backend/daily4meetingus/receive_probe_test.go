package daily4meetingus

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// The receive probe (testdata/receive-probe.sh) is run here only against a
// fake curl on PATH and with no controlling terminal: no network, no
// account. These tests pin its guards and that the bodies it sends are the
// client's.

func runReceiveProbe(t *testing.T, args []string, env ...string) probeRun {
	t.Helper()
	for _, tool := range []string{"bash", "jq"} {
		if _, err := exec.LookPath(tool); err != nil {
			if os.Getenv("CI") != "" {
				t.Fatalf("%s not installed: CI must run the probe guards", tool)
			}
			t.Skipf("%s not installed", tool)
		}
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "curl"), []byte(fakeCurl), 0o755); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(dir, "requests.log")
	cmd := exec.Command("bash", append(args, filepath.Join("testdata", "receive-probe.sh"))...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} // no controlling terminal: never waits for an operator
	cmd.Env = append([]string{
		"PATH=" + dir + string(os.PathListSeparator) + os.Getenv("PATH"),
		"HOME=" + dir,
		"FAKE_LOG=" + logPath,
		"DAILY_API_KEY=" + probeKey,
		"DAILY_DOMAIN=acme.daily.co",
	}, env...)
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	logged, _ := os.ReadFile(logPath)
	return probeRun{out: string(out), log: string(logged), code: code}
}

func TestReceiveProbeGuards(t *testing.T) {
	for name, run := range map[string]probeRun{
		"bash -x":         runReceiveProbe(t, []string{"-x"}),
		"SHELLOPTS":       runReceiveProbe(t, nil, "SHELLOPTS=xtrace"),
		"multi-line key":  runReceiveProbe(t, nil, "DAILY_API_KEY=a\nurl = x"),
		"bad domain":      runReceiveProbe(t, nil, "DAILY_DOMAIN=evil.example/x"),
		"domain path":     runReceiveProbe(t, nil, "DAILY_DOMAIN=acme.daily.co/../x"),
		"no terminal":     runReceiveProbe(t, nil),
		"non-ascii names": runReceiveProbe(t, nil, "LC_ALL=en_US.UTF-8", "DAILY_DOMAIN=acmé.daily.co"),
	} {
		if run.code != 2 || run.log != "" || strings.Contains(run.out, probeKey) {
			t.Errorf("%s: exit %d, requests %q\n%s", name, run.code, run.log, run.out)
		}
	}
	if r := runReceiveProbe(t, nil); !strings.Contains(r.out, "interactive terminal") {
		t.Fatal(r.out)
	}
}

// fnProbe runs the probe's body builders alone (sourced from the script).
const fnProbe = `export LC_ALL=C
eval "$(grep '^USER_A=' "$0")"
eval "$(sed -n -e '/^token_body() {/,/^}/p' -e '/^perm_body() {/,/^}/p' -e '/^by() {/p' "$0")"
`

// The update body the probe sends is exactly UpdateReceive's (the golden),
// and its viewer token receives by byUserId only.
func TestReceiveProbeBodies(t *testing.T) {
	script := filepath.Join("testdata", "receive-probe.sh")
	r := runReceiveProbe(t, []string{"-c", fnProbe + `perm_body fake-session-3 '{"bcdefghijklmnopqrstuvwxyz0123456-1":true,"cdefghijklmnopqrstuvwxyz01234567-1":false}'`, script})
	if r.code != 0 || normalise(t, []byte(r.out)) != normalise(t, loadFixture(t, "update_permissions").Request.Body) {
		t.Fatalf("exit %d\n%s", r.code, r.out)
	}
	r = runReceiveProbe(t, []string{"-c", fnProbe + `token_body grouptest-x probe-viewer "$(by true null)"; token_body grouptest-x probe-sender-a null; by false true`, script})
	lines := strings.Split(strings.TrimSpace(r.out), "\n")
	if r.code != 0 || len(lines) != 3 ||
		!strings.Contains(lines[0], `"canReceive":{"base":false,"byUserId":{"probe-sender-a":true}}`) ||
		!strings.Contains(lines[0], `"canSend":false`) || !strings.Contains(lines[0], `"start_video_off":true`) ||
		!strings.Contains(lines[1], `"canReceive":{"base":true}`) || !strings.Contains(lines[1], `"canSend":true`) ||
		lines[2] != `{"probe-sender-a":false,"probe-sender-b":true}` {
		t.Fatalf("exit %d\n%s", r.code, r.out)
	}
}

// The revoke body the probe sends is exactly RevokeSend's (the golden), and
// its presence check records whether a revoked session is still listed.
func TestReceiveProbeRevoke(t *testing.T) {
	script := filepath.Join("testdata", "receive-probe.sh")
	fns := `export LC_ALL=C
eval "$(sed -n -e '/^revoke_body() {/p' -e '/^listed() {/,/^}/p' "$0")"
`
	r := runReceiveProbe(t, []string{"-c", fns + `revoke_body fake-session-2 fake-session-4`, script})
	if r.code != 0 || normalise(t, []byte(r.out)) != normalise(t, loadFixture(t, "revoke_send").Request.Body) {
		t.Fatalf("exit %d\n%s", r.code, r.out)
	}
	r = runReceiveProbe(t, []string{"-c", fns + `STATUS=200 BODY='{"data":[{"id":"s-1"},{"id":"s-2"}]}'; listed Q-in s-2; listed Q-out s-3; BODY='not json'; listed Q-bad s-1; STATUS=500 BODY='{"data":[{"id":"s-1"}]}'; listed Q-err s-1`, script})
	want := "EVIDENCE Q-in presence still lists the revoked session: y\n" +
		"EVIDENCE Q-out presence still lists the revoked session: n\n" +
		"EVIDENCE Q-bad presence still lists the revoked session: n\n" +
		"EVIDENCE Q-err presence still lists the revoked session: ?\n"
	if r.code != 0 || r.out != want {
		t.Fatalf("exit %d\n%s", r.code, r.out)
	}
}
