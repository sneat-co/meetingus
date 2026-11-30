package provider4meetingus

import (
	"strconv"
	"testing"
	"time"
)

func TestReceiveFromValidate(t *testing.T) {
	a := testAlias(t)
	big := ReceiveFrom{}
	for i := 1; len(big) <= MaxShowConnections; i++ {
		other, err := ParseAlias(aliasText[:30] + strconv.Itoa(10+i/MaxDeviceSlot))
		if err != nil {
			t.Fatal(err)
		}
		big[UserID(other, 1+i%MaxDeviceSlot)] = false
	}
	for _, tc := range []struct {
		name string
		r    ReceiveFrom
		ok   bool
	}{
		{"nil", nil, false},
		{"empty", ReceiveFrom{}, true},
		{"one true one false", ReceiveFrom{UserID(a, 1): true, UserID(a, 2): false}, true},
		{"not a user id", ReceiveFrom{"someone": true}, false},
		{"group selector", ReceiveFrom{"*": true}, false},
		{"over the cap", big, false},
	} {
		if err := tc.r.Validate(); (err == nil) != tc.ok {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
}

// A view-only request must carry a receive list; any other must not.
func TestTokenRequestReceiveFrom(t *testing.T) {
	now := time.Unix(1800000000, 0)
	base := TokenRequest{Room: "as-grpt-abcdefghijklmnopqrstuvwxyz0123456789ABCD", Alias: testAlias(t), Slot: 1, NotBefore: now, Expires: now.Add(time.Minute)}
	for _, tc := range []struct {
		name     string
		viewOnly bool
		from     ReceiveFrom
		ok       bool
	}{
		{"participant without list", false, nil, true},
		{"participant with list", false, ReceiveFrom{}, false},
		{"viewer with empty list", true, ReceiveFrom{}, true},
		{"viewer with list", true, ReceiveFrom{UserID(testAlias(t), 1): true}, true},
		{"viewer without list", true, nil, false},
		{"viewer with bad list", true, ReceiveFrom{"x": true}, false},
	} {
		r := base
		r.ViewOnly, r.ReceiveFrom = tc.viewOnly, tc.from
		if err := r.Validate(); (err == nil) != tc.ok {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
}
