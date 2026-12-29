//! One engine per utility process. Only the host Node-API is used; no Node import library or DLL search.
use super::*;
use std::{
    ffi::{c_char, c_void},
    ptr::null_mut,
    sync::Mutex,
};
type P = *mut c_void;
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> P;
    fn GetProcAddress(handle: P, name: *const c_char) -> P;
}
macro_rules! api {
    ($name:literal,$ty:ty) => {{
        let p = GetProcAddress(
            GetModuleHandleW(std::ptr::null()),
            concat!($name, "\0").as_ptr().cast(),
        );
        if p.is_null() {
            return null_mut();
        }
        std::mem::transmute::<P, $ty>(p)
    }};
}
static SESSION: Mutex<Option<Editor>> = Mutex::new(None);
unsafe extern "C" fn execute(env: P, cb: P) -> P {
    let args = api!(
        "napi_get_cb_info",
        unsafe extern "C" fn(P, P, *mut usize, *mut P, P, P) -> i32
    );
    let info = api!(
        "napi_get_buffer_info",
        unsafe extern "C" fn(P, P, *mut P, *mut usize) -> i32
    );
    let copy = api!(
        "napi_create_buffer_copy",
        unsafe extern "C" fn(P, usize, *const u8, P, *mut P) -> i32
    );
    let (mut argc, mut arg, mut bytes, mut n, mut ret) =
        (1usize, null_mut(), null_mut(), 0usize, null_mut());
    if args(env, cb, &mut argc, &mut arg, null_mut(), null_mut()) != 0
        || argc != 1
        || info(env, arg, &mut bytes, &mut n) != 0
        || bytes.is_null()
        || n == 0
        || n > MAX_DOC + 1
    {
        return null_mut();
    }
    // The synchronous callback never retains the borrowed JS Buffer or calls JS during the borrow.
    let result = std::panic::catch_unwind(|| {
        let req = std::slice::from_raw_parts(bytes.cast::<u8>(), n);
        let mut s = SESSION.lock().map_err(|_| "编辑会话已损坏")?;
        dispatch(&mut s, req)
    })
    .unwrap_or(Err("Rust 编辑核心异常"));
    let out = result.unwrap_or_else(|msg| {
        let mut buf = vec![0];
        buf.extend(msg.as_bytes());
        buf
    });
    if copy(env, out.len(), out.as_ptr(), null_mut(), &mut ret) != 0 {
        return null_mut();
    }
    ret
}
#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(env: P, exports: P) -> P {
    let create = api!(
        "napi_create_function",
        unsafe extern "C" fn(
            P,
            *const c_char,
            usize,
            unsafe extern "C" fn(P, P) -> P,
            P,
            *mut P,
        ) -> i32
    );
    let set = api!(
        "napi_set_named_property",
        unsafe extern "C" fn(P, P, *const c_char, P) -> i32
    );
    let mut f = null_mut();
    if create(env, c"execute".as_ptr(), 7, execute, null_mut(), &mut f) != 0
        || set(env, exports, c"execute".as_ptr(), f) != 0
    {
        return null_mut();
    }
    exports
}
