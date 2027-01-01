use crate::database::WorkspaceDatabase;
use crate::personal_memory::{self as memory, Location, Mode, Reading, Save, Target};
use crate::runtime::State;

fn lock() -> std::sync::MutexGuard<'static, ()> {
    memory::FILES.lock().unwrap_or_else(|e| e.into_inner())
}

#[crate::runtime::command(async)]
pub fn read_personal_memory(
    database: State<'_, WorkspaceDatabase>,
    project_id: Option<String>,
    list_projects: Option<bool>,
) -> Result<Reading, String> {
    let _lock = lock();
    memory::read(
        &memory::active(&database)?,
        project_id.as_deref(),
        list_projects.unwrap_or(false),
    )
}

#[crate::runtime::command(async)]
pub fn save_personal_memory(
    database: State<'_, WorkspaceDatabase>,
    target: Target,
    content: String,
    expected_hash: Option<String>,
    expected_dir: Option<String>,
) -> Result<Save, String> {
    let _lock = lock();
    let root = memory::active(&database)?;
    memory::check_expected_dir(&root, expected_dir.as_deref())?;
    memory::save(&root, target, &content, expected_hash.as_deref())
}

#[crate::runtime::command(async)]
pub fn inspect_personal_memory_dir(
    database: State<'_, WorkspaceDatabase>,
    target_dir: Option<String>,
) -> Result<Location, String> {
    let _lock = lock();
    let path = if target_dir.is_some() {
        memory::target(target_dir)?
    } else {
        memory::active(&database)?
    };
    memory::describe(&path)
}

#[crate::runtime::command(async)]
pub fn set_personal_memory_dir(
    database: State<'_, WorkspaceDatabase>,
    target_dir: Option<String>,
    mode: Mode,
    expected_dir: Option<String>,
) -> Result<Location, String> {
    let _lock = lock();
    memory::change(
        &database,
        &memory::target(target_dir)?,
        mode,
        expected_dir.as_deref(),
    )
}

#[crate::runtime::command(async)]
pub fn open_personal_memory_dir(database: State<'_, WorkspaceDatabase>) -> Result<(), String> {
    #[cfg(feature = "desktop")]
    {
        let _lock = lock();
        let root = memory::active(&database)?;
        let location = memory::describe(&root)?;
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        memory::describe(&root)?;
        super::open::open_directory(location.directory)
    }
    #[cfg(not(feature = "desktop"))]
    {
        let _ = database;
        Err("memory.localOnly".into())
    }
}
