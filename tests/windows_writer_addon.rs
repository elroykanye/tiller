//! Feasibility fixture: take a Windows file lock inside Node's own process.
#![cfg(windows)]
use std::{
    ffi::{c_char, c_void},
    mem, ptr,
};

type Env = *mut c_void;
type Value = *mut c_void;
type Info = *mut c_void;
type Callback = unsafe extern "C" fn(Env, Info) -> Value;

#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    event: *mut c_void,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
    fn LockFileEx(
        file: *mut c_void,
        flags: u32,
        reserved: u32,
        low: u32,
        high: u32,
        overlapped: *mut Overlapped,
    ) -> i32;
}
#[link(name = "ucrt")]
unsafe extern "C" {
    fn _get_osfhandle(fd: i32) -> isize;
}

unsafe fn symbol(name: &'static [u8]) -> *mut c_void {
    // SAFETY: the main module is live and each caller supplies a NUL-terminated symbol.
    unsafe { GetProcAddress(GetModuleHandleW(ptr::null()), name.as_ptr()) }
}

unsafe extern "C" fn lock(env: Env, info: Info) -> Value {
    type GetArgs = unsafe extern "C" fn(
        Env,
        Info,
        *mut usize,
        *mut Value,
        *mut Value,
        *mut *mut c_void,
    ) -> i32;
    type GetInt = unsafe extern "C" fn(Env, Value, *mut i32) -> i32;
    type GetBool = unsafe extern "C" fn(Env, bool, *mut Value) -> i32;
    // SAFETY: each name is a NUL-terminated Node-API symbol; types match Node-API.
    let (args, integer, boolean) = unsafe {
        (
            symbol(b"napi_get_cb_info\0"),
            symbol(b"napi_get_value_int32\0"),
            symbol(b"napi_get_boolean\0"),
        )
    };
    if args.is_null() || integer.is_null() || boolean.is_null() {
        eprintln!("Node-API callback symbols unavailable");
        return ptr::null_mut();
    }
    let args: GetArgs = unsafe { mem::transmute(args) };
    let integer: GetInt = unsafe { mem::transmute(integer) };
    let boolean: GetBool = unsafe { mem::transmute(boolean) };
    let mut count = 1usize;
    let mut value = ptr::null_mut();
    let mut fd = -1;
    // SAFETY: Node supplied live env/info and all output pointers are writable.
    if unsafe {
        args(
            env,
            info,
            &mut count,
            &mut value,
            ptr::null_mut(),
            ptr::null_mut(),
        )
    } != 0
        || count != 1
        || unsafe { integer(env, value, &mut fd) } != 0
        || fd < 0
    {
        return ptr::null_mut();
    }
    // SAFETY: fd is a descriptor owned by this Node process; invalid descriptors are rejected.
    eprintln!("Node-API callback received descriptor {fd}");
    let handle = unsafe { _get_osfhandle(fd) };
    eprintln!("Descriptor resolved: {}", handle != -1);
    let mut overlap = Overlapped {
        internal: 0,
        internal_high: 0,
        offset: 0,
        offset_high: 0,
        event: ptr::null_mut(),
    };
    let locked = handle != -1
        && unsafe {
            LockFileEx(
                handle as *mut c_void,
                3,
                0,
                u32::MAX,
                u32::MAX,
                &mut overlap,
            )
        } != 0;
    eprintln!("Windows lock acquired: {locked}");
    let mut result = ptr::null_mut();
    // SAFETY: env is live and result is writable.
    if unsafe { boolean(env, locked, &mut result) } != 0 {
        return ptr::null_mut();
    }
    result
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: Env, exports: Value) -> Value {
    type Create = unsafe extern "C" fn(
        Env,
        *const c_char,
        usize,
        Option<Callback>,
        *mut c_void,
        *mut Value,
    ) -> i32;
    type Set = unsafe extern "C" fn(Env, Value, *const c_char, Value) -> i32;
    // SAFETY: both names are NUL-terminated Node-API symbols.
    let (create, set) = unsafe {
        (
            symbol(b"napi_create_function\0"),
            symbol(b"napi_set_named_property\0"),
        )
    };
    if create.is_null() || set.is_null() {
        eprintln!("Node-API registration symbols unavailable");
        return ptr::null_mut();
    }
    let create: Create = unsafe { mem::transmute(create) };
    let set: Set = unsafe { mem::transmute(set) };
    let mut function = ptr::null_mut();
    // SAFETY: env/exports are supplied by Node, names are NUL-terminated, and function is writable.
    if unsafe {
        create(
            env,
            c"lock".as_ptr(),
            4,
            Some(lock),
            ptr::null_mut(),
            &mut function,
        )
    } != 0
        || unsafe { set(env, exports, c"lock".as_ptr(), function) } != 0
    {
        return ptr::null_mut();
    }
    exports
}
