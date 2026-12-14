//! The server owns its services. Long-lived workers only hold weak handles
//! so a repository watcher or relay cannot keep the host alive on shutdown.
use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::marker::PhantomData;
use std::sync::{Arc, Mutex, Weak};

use serde_json::Value;
pub use termexo_command::command;
pub use tokio::task as async_runtime;

type Services = Mutex<HashMap<TypeId, Arc<dyn Any + Send + Sync>>>;

#[derive(Default)]
pub struct Host(Arc<Services>);

impl Host {
    pub fn handle(&self) -> AppHandle {
        AppHandle(Arc::downgrade(&self.0))
    }
}

#[derive(Clone)]
pub struct AppHandle(Weak<Services>);

impl AppHandle {
    pub fn manage<T: Send + Sync + 'static>(&self, service: T) {
        let host = self.0.upgrade().expect("host must exist during setup");
        let old = host
            .lock()
            .unwrap()
            .insert(TypeId::of::<T>(), Arc::new(service));
        assert!(
            old.is_none(),
            "duplicate service {}",
            std::any::type_name::<T>()
        );
    }

    pub fn state<T: Send + Sync + 'static>(&self) -> State<'_, T> {
        let host = self.0.upgrade().expect("host stopped");
        let service = host
            .lock()
            .unwrap()
            .get(&TypeId::of::<T>())
            .cloned()
            .and_then(|value| value.downcast::<T>().ok())
            .unwrap_or_else(|| panic!("missing service {}", std::any::type_name::<T>()));
        State(service, PhantomData)
    }
}

pub struct State<'a, T>(Arc<T>, PhantomData<&'a T>);

impl<T> State<'_, T> {
    pub fn inner(&self) -> &T {
        &self.0
    }
}

impl<T> std::ops::Deref for State<'_, T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

pub fn argument<T: serde::de::DeserializeOwned>(
    args: &Value,
    key: &str,
    optional: bool,
) -> Result<T, Value> {
    match args.get(key) {
        Some(value) => T::deserialize(value),
        None if optional => T::deserialize(Value::Null),
        None => return Err(Value::String(format!("缺少参数 {key}"))),
    }
    .map_err(|error| Value::String(format!("参数 {key} 无效：{error}")))
}

pub fn version(_: &AppHandle) -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}
pub fn is_dev() -> bool {
    false
}

pub fn asset(_: &AppHandle, path: &str) -> Option<crate::runtime::Asset> {
    let bytes: &[u8] = include!(concat!(env!("OUT_DIR"), "/workbench.rs"));
    let mime_type = match path.rsplit('.').next()? {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "png" => "image/png",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "json" => "application/json",
        _ => "application/octet-stream",
    };
    Some(crate::runtime::Asset {
        bytes: bytes.to_vec(),
        mime_type: mime_type.into(),
    })
}
