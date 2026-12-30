//! Node bridge for the same managed-writer reservation used by Rust clients.
#![cfg(windows)]
use std::{
    collections::HashSet,
    ffi::{OsString, c_char, c_void},
    mem,
    os::windows::ffi::OsStringExt,
    path::PathBuf,
    ptr,
    sync::{Mutex, OnceLock},
};

use tiller_native_sessions::{ManagedWriterGuard, Registry};

struct Lease {
    _writer: ManagedWriterGuard,
    _registry: Registry,
}

fn leases() -> &'static Mutex<HashSet<usize>> {
    static LEASES: OnceLock<Mutex<HashSet<usize>>> = OnceLock::new();
    LEASES.get_or_init(|| Mutex::new(HashSet::new()))
}

type Env = *mut c_void;
type Value = *mut c_void;
type Info = *mut c_void;
type Callback = unsafe extern "C" fn(Env, Info) -> Value;
type Finalizer = unsafe extern "C" fn(Env, *mut c_void, *mut c_void);

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
}

unsafe fn symbol(name: &'static [u8]) -> *mut c_void {
    unsafe { GetProcAddress(GetModuleHandleW(ptr::null()), name.as_ptr()) }
}

unsafe extern "C" fn finalize(_env: Env, data: *mut c_void, _hint: *mut c_void) {
    if !data.is_null()
        && leases()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&(data as usize))
    {
        unsafe { drop(Box::from_raw(data.cast::<Lease>())) };
    }
}

unsafe extern "C" fn append_history(env: Env, info: Info) -> Value {
    unsafe { write_session(env, info, WriteKind::Append) }
}

unsafe extern "C" fn save_session(env: Env, info: Info) -> Value {
    unsafe { write_session(env, info, WriteKind::Save) }
}

unsafe extern "C" fn recover_history(env: Env, info: Info) -> Value {
    unsafe { write_session(env, info, WriteKind::Recover) }
}

unsafe extern "C" fn read_session(env: Env, info: Info) -> Value {
    unsafe { write_session(env, info, WriteKind::Read) }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WriteKind {
    Append,
    Save,
    Recover,
    Read,
}

unsafe fn write_session(env: Env, info: Info, kind: WriteKind) -> Value {
    type GetArgs = unsafe extern "C" fn(
        Env,
        Info,
        *mut usize,
        *mut Value,
        *mut Value,
        *mut *mut c_void,
    ) -> i32;
    type GetString = unsafe extern "C" fn(Env, Value, *mut c_char, usize, *mut usize) -> i32;
    type GetExternal = unsafe extern "C" fn(Env, Value, *mut *mut c_void) -> i32;
    type GetBool = unsafe extern "C" fn(Env, Value, *mut bool) -> i32;
    type IsBuffer = unsafe extern "C" fn(Env, Value, *mut bool) -> i32;
    type GetBuffer = unsafe extern "C" fn(Env, Value, *mut *mut c_void, *mut usize) -> i32;
    type GetUndefined = unsafe extern "C" fn(Env, *mut Value) -> i32;
    type CreateString = unsafe extern "C" fn(Env, *const c_char, usize, *mut Value) -> i32;
    type Throw = unsafe extern "C" fn(Env, *const c_char, *const c_char) -> i32;
    let (args, string, external, boolean, is_buffer, get_buffer, undefined, create_string, throw) = unsafe {
        (
            symbol(b"napi_get_cb_info\0"),
            symbol(b"napi_get_value_string_utf8\0"),
            symbol(b"napi_get_value_external\0"),
            symbol(b"napi_get_value_bool\0"),
            symbol(b"napi_is_buffer\0"),
            symbol(b"napi_get_buffer_info\0"),
            symbol(b"napi_get_undefined\0"),
            symbol(b"napi_create_string_utf8\0"),
            symbol(b"napi_throw_error\0"),
        )
    };
    if [
        args,
        string,
        external,
        boolean,
        is_buffer,
        get_buffer,
        undefined,
        create_string,
        throw,
    ]
    .iter()
    .any(|p| p.is_null())
    {
        return ptr::null_mut();
    }
    let args: GetArgs = unsafe { mem::transmute(args) };
    let string: GetString = unsafe { mem::transmute(string) };
    let external: GetExternal = unsafe { mem::transmute(external) };
    let boolean: GetBool = unsafe { mem::transmute(boolean) };
    let is_buffer: IsBuffer = unsafe { mem::transmute(is_buffer) };
    let get_buffer: GetBuffer = unsafe { mem::transmute(get_buffer) };
    let undefined: GetUndefined = unsafe { mem::transmute(undefined) };
    let create_string: CreateString = unsafe { mem::transmute(create_string) };
    let throw: Throw = unsafe { mem::transmute(throw) };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, ()> {
        let expected = match kind {
            WriteKind::Append => 3,
            WriteKind::Save => 4,
            WriteKind::Recover | WriteKind::Read => 2,
        };
        let mut count = expected;
        let mut values = [ptr::null_mut(); 4];
        if unsafe {
            args(
                env,
                info,
                &mut count,
                values.as_mut_ptr(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        } != 0
            || count != expected
        {
            return Err(());
        }
        let mut pointer = ptr::null_mut();
        if unsafe { external(env, values[0], &mut pointer) } != 0 || pointer.is_null() {
            return Err(());
        }
        let read_string = |value| -> Result<Vec<u8>, ()> {
            let mut len = 0;
            if unsafe { string(env, value, ptr::null_mut(), 0, &mut len) } != 0 {
                return Err(());
            }
            let mut bytes = vec![0u8; len.checked_add(1).ok_or(())?];
            let mut written = 0;
            if unsafe {
                string(
                    env,
                    value,
                    bytes.as_mut_ptr().cast(),
                    bytes.len(),
                    &mut written,
                )
            } != 0
                || written != len
            {
                return Err(());
            }
            bytes.truncate(len);
            Ok(bytes)
        };
        let name = read_string(values[1])?;
        let name = std::str::from_utf8(&name).map_err(|_| ())?;
        let mut is_buf = false;
        if !matches!(kind, WriteKind::Recover | WriteKind::Read)
            && unsafe { is_buffer(env, values[2], &mut is_buf) } != 0
        {
            return Err(());
        }
        let record = if matches!(kind, WriteKind::Recover | WriteKind::Read) {
            Vec::new()
        } else if is_buf {
            let mut data = ptr::null_mut();
            let mut len = 0;
            if unsafe { get_buffer(env, values[2], &mut data, &mut len) } != 0
                || (len > 0 && data.is_null())
            {
                return Err(());
            }
            if len == 0 {
                Vec::new()
            } else {
                unsafe { std::slice::from_raw_parts(data.cast::<u8>(), len) }.to_vec()
            }
        } else {
            read_string(values[2])?
        };
        let guard = leases().lock().map_err(|_| ())?;
        if !guard.contains(&(pointer as usize)) {
            return Err(());
        }
        // The address is registered until finalization, which uses the same mutex.
        let lease = unsafe { &*pointer.cast::<Lease>() };
        if kind == WriteKind::Save {
            let mut replace = false;
            if unsafe { boolean(env, values[3], &mut replace) } != 0 {
                return Err(());
            }
            lease
                ._writer
                .save_session_file(name, &record, replace)
                .map_err(|_| ())?;
        } else if kind == WriteKind::Append {
            lease
                ._writer
                .append_history_entry(name, &record)
                .map_err(|_| ())?;
        } else if kind == WriteKind::Recover {
            lease._writer.recover_history_tail(name).map_err(|_| ())?;
        } else {
            let bytes = lease._writer.read_session_file(name).map_err(|_| ())?;
            std::str::from_utf8(&bytes).map_err(|_| ())?;
            let mut output = ptr::null_mut();
            if unsafe { create_string(env, bytes.as_ptr().cast(), bytes.len(), &mut output) } != 0 {
                return Err(());
            }
            return Ok(output);
        }
        let mut output = ptr::null_mut();
        if unsafe { undefined(env, &mut output) } != 0 {
            return Err(());
        }
        Ok(output)
    }));
    match result {
        Ok(Ok(value)) => value,
        _ => {
            unsafe {
                throw(
                    env,
                    ptr::null(),
                    c"Could not safely save the session history.".as_ptr(),
                )
            };
            ptr::null_mut()
        }
    }
}

// Windows does not let Node open a directory with ordinary file flags for a
// directory flush. Reuse the private-directory implementation instead.
unsafe extern "C" fn sync_directory(env: Env, info: Info) -> Value {
    type GetArgs = unsafe extern "C" fn(
        Env,
        Info,
        *mut usize,
        *mut Value,
        *mut Value,
        *mut *mut c_void,
    ) -> i32;
    type GetString = unsafe extern "C" fn(Env, Value, *mut u16, usize, *mut usize) -> i32;
    type GetUndefined = unsafe extern "C" fn(Env, *mut Value) -> i32;
    type Throw = unsafe extern "C" fn(Env, *const c_char, *const c_char) -> i32;
    let (args, string, undefined, throw) = unsafe {
        (
            symbol(b"napi_get_cb_info\0"),
            symbol(b"napi_get_value_string_utf16\0"),
            symbol(b"napi_get_undefined\0"),
            symbol(b"napi_throw_error\0"),
        )
    };
    if args.is_null() || string.is_null() || undefined.is_null() || throw.is_null() {
        return ptr::null_mut();
    }
    let args: GetArgs = unsafe { mem::transmute(args) };
    let string: GetString = unsafe { mem::transmute(string) };
    let undefined: GetUndefined = unsafe { mem::transmute(undefined) };
    let throw: Throw = unsafe { mem::transmute(throw) };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, ()> {
        let mut count = 1;
        let mut value = ptr::null_mut();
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
        {
            return Err(());
        }
        let mut len = 0;
        if unsafe { string(env, value, ptr::null_mut(), 0, &mut len) } != 0
            || len == 0
            || len > 32767
        {
            return Err(());
        }
        let mut buf = vec![0u16; len + 1];
        let mut written = 0;
        if unsafe { string(env, value, buf.as_mut_ptr(), buf.len(), &mut written) } != 0
            || written != len
            || buf[..len].contains(&0)
        {
            return Err(());
        }
        let path = PathBuf::from(OsString::from_wide(&buf[..len]));
        if !path.is_absolute() {
            return Err(());
        }
        tiller_native_sessions::windows_private_dir::sync_directory(&path).map_err(|_| ())?;
        let mut output = ptr::null_mut();
        if unsafe { undefined(env, &mut output) } != 0 {
            return Err(());
        }
        Ok(output)
    }));
    match result {
        Ok(Ok(value)) => value,
        _ => {
            unsafe {
                throw(
                    env,
                    ptr::null(),
                    c"Could not safely save the session directory.".as_ptr(),
                )
            };
            ptr::null_mut()
        }
    }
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
    type GetString = unsafe extern "C" fn(Env, Value, *mut u16, usize, *mut usize) -> i32;
    type External =
        unsafe extern "C" fn(Env, *mut c_void, Option<Finalizer>, *mut c_void, *mut Value) -> i32;
    type Throw = unsafe extern "C" fn(Env, *const c_char, *const c_char) -> i32;
    let (args, string, external, throw) = unsafe {
        (
            symbol(b"napi_get_cb_info\0"),
            symbol(b"napi_get_value_string_utf16\0"),
            symbol(b"napi_create_external\0"),
            symbol(b"napi_throw_error\0"),
        )
    };
    if args.is_null() || string.is_null() || external.is_null() || throw.is_null() {
        return ptr::null_mut();
    }
    let args: GetArgs = unsafe { mem::transmute(args) };
    let string: GetString = unsafe { mem::transmute(string) };
    let external: External = unsafe { mem::transmute(external) };
    let throw: Throw = unsafe { mem::transmute(throw) };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, ()> {
        let mut count = 1;
        let mut value = ptr::null_mut();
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
        {
            return Err(());
        }
        let mut len = 0;
        if unsafe { string(env, value, ptr::null_mut(), 0, &mut len) } != 0
            || len == 0
            || len > 32767
        {
            return Err(());
        }
        let mut buf = vec![0u16; len + 1];
        let mut written = 0;
        if unsafe { string(env, value, buf.as_mut_ptr(), buf.len(), &mut written) } != 0
            || written != len
            || buf[..len].contains(&0)
        {
            return Err(());
        }
        let path = PathBuf::from(OsString::from_wide(&buf[..len]));
        if !path.is_absolute() {
            return Err(());
        }
        let id = path.file_name().and_then(|name| name.to_str()).ok_or(())?;
        let sessions = path.parent().ok_or(())?;
        if sessions.file_name() != Some(std::ffi::OsStr::new("native-v1")) {
            return Err(());
        }
        let profile = sessions.parent().ok_or(())?;
        let registry = Registry::at(profile);
        let writer = match std::env::var("TILLER_ADMISSION_ATTEMPT") {
            Ok(attempt) => registry.lock_supervised_writer(id, &attempt),
            Err(std::env::VarError::NotPresent) => registry.lock_fresh_writer(id),
            Err(std::env::VarError::NotUnicode(_)) => return Err(()),
        }
        .map_err(|_| ())?;
        let data = Box::into_raw(Box::new(Lease {
            _writer: writer,
            _registry: registry,
        }))
        .cast::<c_void>();
        leases()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(data as usize);
        let mut result = ptr::null_mut();
        if unsafe { external(env, data, Some(finalize), ptr::null_mut(), &mut result) } != 0 {
            leases()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&(data as usize));
            unsafe { drop(Box::from_raw(data.cast::<Lease>())) };
            return Err(());
        }
        Ok(result)
    }));
    match result {
        Ok(Ok(value)) => value,
        _ => {
            unsafe {
                throw(
                    env,
                    ptr::null(),
                    c"This session is still completing earlier work or needs recovery.".as_ptr(),
                )
            };
            ptr::null_mut()
        }
    }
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
    let (create, set) = unsafe {
        (
            symbol(b"napi_create_function\0"),
            symbol(b"napi_set_named_property\0"),
        )
    };
    if create.is_null() || set.is_null() {
        return ptr::null_mut();
    }
    let create: Create = unsafe { mem::transmute(create) };
    let set: Set = unsafe { mem::transmute(set) };
    let mut function = ptr::null_mut();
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
    let mut append = ptr::null_mut();
    if unsafe {
        create(
            env,
            c"appendHistory".as_ptr(),
            13,
            Some(append_history),
            ptr::null_mut(),
            &mut append,
        )
    } != 0
        || unsafe { set(env, exports, c"appendHistory".as_ptr(), append) } != 0
    {
        return ptr::null_mut();
    }
    let mut save = ptr::null_mut();
    if unsafe {
        create(
            env,
            c"saveSession".as_ptr(),
            11,
            Some(save_session),
            ptr::null_mut(),
            &mut save,
        )
    } != 0
        || unsafe { set(env, exports, c"saveSession".as_ptr(), save) } != 0
    {
        return ptr::null_mut();
    }
    let mut sync = ptr::null_mut();
    let mut read = ptr::null_mut();
    if unsafe {
        create(
            env,
            c"readSession".as_ptr(),
            11,
            Some(read_session),
            ptr::null_mut(),
            &mut read,
        )
    } != 0
        || unsafe { set(env, exports, c"readSession".as_ptr(), read) } != 0
    {
        return ptr::null_mut();
    }
    let mut recover = ptr::null_mut();
    if unsafe {
        create(
            env,
            c"recoverHistory".as_ptr(),
            14,
            Some(recover_history),
            ptr::null_mut(),
            &mut recover,
        )
    } != 0
        || unsafe { set(env, exports, c"recoverHistory".as_ptr(), recover) } != 0
    {
        return ptr::null_mut();
    }
    if unsafe {
        create(
            env,
            c"syncDirectory".as_ptr(),
            13,
            Some(sync_directory),
            ptr::null_mut(),
            &mut sync,
        )
    } != 0
        || unsafe { set(env, exports, c"syncDirectory".as_ptr(), sync) } != 0
    {
        return ptr::null_mut();
    }
    exports
}
