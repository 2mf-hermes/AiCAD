//go:build windows

/* ============================================================================
   宿主輔助函式 (Windows)
   ----------------------------------------------------------------------------
   分成獨立檔案的理由：main.go 應該只讀得到「這個 App 做什麼」，
   平台細節（Win32 MessageBox、版本字串）不該混在流程裡。
   ========================================================================== */

package main

import (
	"context"
	"syscall"
	"time"
	"unsafe"
)

// 建置時可用 -ldflags "-X main.version=1.2.3" 覆寫
var version = "0.4.2"

func appVersion() string { return version }

func contextWithTimeout(parent context.Context, d time.Duration) (context.Context, func()) {
	return context.WithTimeout(parent, d)
}

var (
	user32                = syscall.NewLazyDLL("user32.dll")
	procMsgBoxW           = user32.NewProc("MessageBoxW")
	procSetWindowLongPtrW = user32.NewProc("SetWindowLongPtrW")
	procCallWindowProcW   = user32.NewProc("CallWindowProcW")
	procDestroyWindow     = user32.NewProc("DestroyWindow")
	procSetWindowsHookEx  = user32.NewProc("SetWindowsHookExW")
	procUnhookWindowsHook = user32.NewProc("UnhookWindowsHookEx")
	procCallNextHookEx    = user32.NewProc("CallNextHookEx")
	procGetClassName      = user32.NewProc("GetClassNameW")
	procGetCurrentThread  = syscall.NewLazyDLL("kernel32.dll").NewProc("GetCurrentThreadId")
)

const (
	mbOK          = 0x00000000
	mbIconError   = 0x00000010
	mbSetForeword = 0x00010000
	gwlpWndProc   = -4
	wmClose       = 0x0010
)

type closeInterceptor struct {
	hwnd       uintptr
	oldWndProc uintptr
	callback   uintptr
	allowClose bool
	pending    bool
	onClose    func()
}

// WebView2 pumps messages before returning its window. Catch the creation of
// its top-level host on this thread so WM_CLOSE cannot destroy it mid-startup.
func watchWebViewCreation() (*closeInterceptor, func(), error) {
	guard := &closeInterceptor{}
	callback := syscall.NewCallback(func(code int32, hwnd, lp uintptr) uintptr {
		const hcbtCreateWnd = 3
		if code == hcbtCreateWnd && guard.hwnd == 0 {
			var name [16]uint16
			n, _, _ := procGetClassName.Call(hwnd, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)))
			if n != 0 && syscall.UTF16ToString(name[:]) == "webview" {
				guard.install(hwnd)
			}
		}
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(code), hwnd, lp)
		return ret
	})
	const whCBT = 5
	thread, _, _ := procGetCurrentThread.Call()
	hook, _, err := procSetWindowsHookEx.Call(whCBT, callback, 0, thread)
	if hook == 0 {
		return nil, nil, err
	}
	return guard, func() { procUnhookWindowsHook.Call(hook) }, nil
}

func (c *closeInterceptor) install(hwnd uintptr) {
	c.callback = syscall.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
		if msg == wmClose {
			if c.allowClose {
				procDestroyWindow.Call(hwnd)
				return 0
			}
			if c.onClose != nil {
				c.onClose()
			} else {
				c.pending = true
			}
			return 0
		}
		ret, _, _ := procCallWindowProcW.Call(c.oldWndProc, hwnd, msg, wp, lp)
		return ret
	})
	old, _, _ := procSetWindowLongPtrW.Call(hwnd, ^uintptr(3), c.callback)
	if old != 0 {
		c.hwnd = hwnd
		c.oldWndProc = old
	}
}

func (c *closeInterceptor) closeNow() {
	if c == nil || c.hwnd == 0 {
		return
	}
	c.allowClose = true
	procDestroyWindow.Call(c.hwnd)
}

// 已編譯為 -H windowsgui，沒有主控台可印訊息，啟動期錯誤必須用對話框呈現，
// 否則使用者雙擊後只會看到「什麼都沒發生」。
func showMessageBox(title, text string) {
	t, err := syscall.UTF16PtrFromString(title)
	if err != nil {
		return
	}
	b, err := syscall.UTF16PtrFromString(text)
	if err != nil {
		return
	}
	procMsgBoxW.Call(
		0,
		uintptr(unsafe.Pointer(b)),
		uintptr(unsafe.Pointer(t)),
		uintptr(mbOK|mbIconError|mbSetForeword),
	)
}
