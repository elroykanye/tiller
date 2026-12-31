//! Verify a macOS Unix-socket peer against the running Tiller's signed code.
//!
//! The kernel-provided audit token binds the code lookup to a process instance;
//! a PID or the pathname returned by proc_pidpath can be reused or replaced.
use core_foundation::{
    base::{CFGetTypeID, TCFType},
    data::{CFData, CFDataGetBytePtr, CFDataGetLength, CFDataGetTypeID, CFDataRef},
    dictionary::{CFDictionary, CFDictionaryGetValue, CFDictionaryRef},
    string::CFStringRef,
};
use security_framework::os::macos::code_signing::{
    Flags, GuestAttributes, SecCode, SecRequirement,
};
use std::{ffi::c_void, io, os::fd::AsRawFd, str::FromStr};

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecCodeInfoUnique: CFStringRef;
    fn SecCodeCopySigningInformation(
        code: *const c_void,
        flags: u32,
        information: *mut CFDictionaryRef,
    ) -> i32;
}

fn code_hash(code: &SecCode) -> io::Result<Vec<u8>> {
    let mut dictionary = std::ptr::null();
    // SAFETY: SecCode is alive, the out pointer is valid, and the returned
    // dictionary follows Core Foundation's create rule.
    let status = unsafe {
        SecCodeCopySigningInformation(code.as_concrete_TypeRef().cast(), 0, &mut dictionary)
    };
    if status != 0 || dictionary.is_null() {
        return Err(io::Error::other(format!(
            "Unable to inspect the running code ({status})"
        )));
    }
    // SAFETY: success returned a retained dictionary.
    let dictionary =
        unsafe { CFDictionary::<*const c_void, *const c_void>::wrap_under_create_rule(dictionary) };
    // SAFETY: the dictionary and Security's constant live for this call.
    let value = unsafe {
        CFDictionaryGetValue(dictionary.as_concrete_TypeRef(), kSecCodeInfoUnique.cast())
    };
    if value.is_null() || unsafe { CFGetTypeID(value) != CFDataGetTypeID() } {
        return Err(io::Error::other(
            "The running Tiller has no signed code identity",
        ));
    }
    let data = value.cast::<std::ffi::c_void>() as CFDataRef;
    // SAFETY: the value is a CFData retained by the live dictionary.
    let size = unsafe { CFDataGetLength(data) };
    if size != 20 {
        return Err(io::Error::other("Unexpected signed code identity"));
    }
    // SAFETY: CFData guarantees size readable bytes until the dictionary drops.
    Ok(unsafe { std::slice::from_raw_parts(CFDataGetBytePtr(data), size as usize) }.to_vec())
}

pub(crate) fn same_binary(stream: &impl AsRawFd) -> io::Result<bool> {
    let mut audit = [0u32; 8];
    let mut size = std::mem::size_of_val(&audit) as libc::socklen_t;
    // SAFETY: audit and size are writable buffers of the lengths passed in.
    if unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERTOKEN,
            audit.as_mut_ptr().cast(),
            &mut size,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if size as usize != std::mem::size_of_val(&audit) {
        return Err(io::Error::other("Invalid peer audit token"));
    }
    // SAFETY: audit is a fully initialized fixed-size array.
    let bytes = unsafe {
        std::slice::from_raw_parts(audit.as_ptr().cast::<u8>(), std::mem::size_of_val(&audit))
    };
    let token = CFData::from_buffer(bytes);
    let mut attrs = GuestAttributes::new();
    attrs.set_audit_token(token.as_concrete_TypeRef());
    let this = SecCode::for_self(Flags::NONE).map_err(io::Error::other)?;
    let hash = code_hash(&this)?;
    let hex: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    let requirement =
        SecRequirement::from_str(&format!("cdhash H\"{hex}\"")).map_err(io::Error::other)?;
    // Validate self as well, so a changed executable cannot set the expected
    // identity merely by replacing the file on disk.
    this.check_validity(Flags::NONE, &requirement)
        .map_err(io::Error::other)?;
    let peer =
        SecCode::copy_guest_with_attribues(None, &attrs, Flags::NONE).map_err(io::Error::other)?;
    Ok(peer.check_validity(Flags::NONE, &requirement).is_ok())
}
