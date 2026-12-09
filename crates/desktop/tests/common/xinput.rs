// Real X input for the native checks: the X server injects pointer and key events through XTest, as a mouse and a
// keyboard would, so a control the app ignores fails the walk. Shared by the smoke (native.rs) and the tour (tour.rs).
#![allow(dead_code)]
use std::time::Duration;

/// Moves the pointer to a root-window point through XTest and leaves it there.
pub fn real_move(x: i32, y: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(
            !display.is_null(),
            "real pointer input needs an X11 display"
        );
        (xtst.XTestFakeMotionEvent)(display, -1, x, y, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// Type printable ASCII and Enter through XTest on the private test display (a shell command: the smoke's terminal).
pub fn real_type(text: &str) {
    type_keys(text, true);
}

/// Type exactly the text, with no Enter after it: a field the walk confirms as a step of its own (the tour's Ctrl K search,
/// where a trailing Enter ran the first match before the step that presses Enter).
pub fn real_type_text(text: &str) {
    type_keys(text, false);
}

fn type_keys(text: &str, enter: bool) {
    use std::ffi::CString;
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real keyboard input");
    let xtst = Xf86vmode::open().expect("libXtst for real keyboard input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(
            !display.is_null(),
            "real keyboard input needs an X11 display"
        );
        for ch in text.chars().chain(enter.then_some('\n')) {
            let (name, shift) = key_name(ch);
            let keysym = (xlib.XStringToKeysym)(CString::new(name).unwrap().as_ptr());
            let keycode = (xlib.XKeysymToKeycode)(display, keysym);
            assert_ne!(keycode, 0, "test key is unavailable");
            let shift_code =
                (xlib.XKeysymToKeycode)(display, (xlib.XStringToKeysym)(c"Shift_L".as_ptr()))
                    as u32;
            if shift {
                (xtst.XTestFakeKeyEvent)(display, shift_code, 1, 0);
            }
            (xtst.XTestFakeKeyEvent)(display, keycode as u32, 1, 0);
            (xtst.XTestFakeKeyEvent)(display, keycode as u32, 0, 0);
            if shift {
                (xtst.XTestFakeKeyEvent)(display, shift_code, 0, 0);
            }
            (xlib.XFlush)(display);
            std::thread::sleep(Duration::from_millis(15));
        }
        (xlib.XCloseDisplay)(display);
    }
}

/// One left click at a root-window point through XTest, the way the X server injects a real mouse: move, press, release.
pub fn real_click(x: i32, y: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(
            !display.is_null(),
            "real pointer input needs an X11 display"
        );
        (xtst.XTestFakeMotionEvent)(display, -1, x, y, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(150));
        (xtst.XTestFakeButtonEvent)(display, 1, 1, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(60));
        (xtst.XTestFakeButtonEvent)(display, 1, 0, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// One left-button drag between two root-window points through XTest: move, press, move in steps, release.
pub fn real_drag(x1: i32, y1: i32, x2: i32, y2: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(
            !display.is_null(),
            "real pointer input needs an X11 display"
        );
        (xtst.XTestFakeMotionEvent)(display, -1, x1, y1, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(150));
        (xtst.XTestFakeButtonEvent)(display, 1, 1, 0);
        (xlib.XFlush)(display);
        for step in 1..=10 {
            std::thread::sleep(Duration::from_millis(30));
            (xtst.XTestFakeMotionEvent)(
                display,
                -1,
                x1 + (x2 - x1) * step / 10,
                y1 + (y2 - y1) * step / 10,
                0,
            );
            (xlib.XFlush)(display);
        }
        std::thread::sleep(Duration::from_millis(60));
        (xtst.XTestFakeButtonEvent)(display, 1, 0, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// The X keysym name for a printable ASCII character, and whether a US layout needs Shift for it.
fn key_name(ch: char) -> (String, bool) {
    const SHIFTED: &str = "~!@#$%^&*()_+{}|:\"<>?";
    const BASE: &str = "`1234567890-=[]\\;',./";
    let named = |c: char| match c {
        '\n' => "Return",
        ' ' => "space",
        '`' => "grave",
        '-' => "minus",
        '=' => "equal",
        '[' => "bracketleft",
        ']' => "bracketright",
        '\\' => "backslash",
        ';' => "semicolon",
        '\'' => "apostrophe",
        ',' => "comma",
        '.' => "period",
        '/' => "slash",
        _ => "",
    };
    if ch.is_ascii_uppercase() {
        return (ch.to_ascii_lowercase().to_string(), true);
    }
    if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
        return (ch.to_string(), false);
    }
    if let Some(i) = SHIFTED.find(ch) {
        let base = BASE.chars().nth(i).unwrap();
        let name = named(base);
        return (
            if name.is_empty() {
                base.to_string()
            } else {
                name.to_owned()
            },
            true,
        );
    }
    let name = named(ch);
    assert!(!name.is_empty(), "unsupported test key {ch:?}");
    (name.to_owned(), false)
}

/// Press one key chord through XTest, such as "ctrl+k", "ctrl+comma", "Escape" or "shift+Tab": modifiers down, the key,
/// then modifiers up in reverse. Key names are X keysym names.
pub fn real_key(chord: &str) {
    use std::ffi::CString;
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real keyboard input");
    let xtst = Xf86vmode::open().expect("libXtst for real keyboard input");
    let parts: Vec<&str> = chord.split('+').collect();
    let (key, mods) = parts.split_last().expect("a key");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(
            !display.is_null(),
            "real keyboard input needs an X11 display"
        );
        let code = |name: &str| {
            let name = match name {
                "ctrl" => "Control_L",
                "shift" => "Shift_L",
                "alt" => "Alt_L",
                n => n,
            };
            let c = (xlib.XKeysymToKeycode)(
                display,
                (xlib.XStringToKeysym)(CString::new(name).unwrap().as_ptr()),
            );
            assert_ne!(c, 0, "test key {name} is unavailable");
            c as u32
        };
        let mods: Vec<u32> = mods.iter().map(|m| code(m)).collect();
        for m in &mods {
            (xtst.XTestFakeKeyEvent)(display, *m, 1, 0);
        }
        let k = code(key);
        (xtst.XTestFakeKeyEvent)(display, k, 1, 0);
        (xtst.XTestFakeKeyEvent)(display, k, 0, 0);
        for m in mods.iter().rev() {
            (xtst.XTestFakeKeyEvent)(display, *m, 0, 0);
        }
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}
