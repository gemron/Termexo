fn main() {
    #[cfg(feature = "desktop")]
    tauri_build::build();
    #[cfg(not(feature = "desktop"))]
    embed_workbench();
}

/// Only files from the built web bundle can be served, never paths from the host.
#[cfg(not(feature = "desktop"))]
fn embed_workbench() {
    use std::{env, fs, path::PathBuf};
    let root = PathBuf::from("../apps/desktop-ui/dist/desktop-ui/browser");
    println!("cargo:rerun-if-changed={}", root.display());
    assert!(
        root.join("index.html").is_file(),
        "Build the browser workbench first with npm run build"
    );
    let mut dirs = vec![root.clone()];
    let mut entries = Vec::new();
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let file_type = entry.file_type().unwrap();
            if file_type.is_dir() {
                dirs.push(entry.path());
            } else if file_type.is_file() {
                let path = entry.path();
                let name = path
                    .strip_prefix(&root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/");
                entries.push(format!(
                    "{name:?} => include_bytes!({:?}).as_slice(),",
                    path.canonicalize().unwrap()
                ));
            }
        }
    }
    entries.sort();
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("workbench.rs");
    fs::write(
        output,
        format!("match path {{ {} _ => return None }}", entries.join("\n")),
    )
    .unwrap();
}
