//! The desktop and Fleet use the same executor as the standalone Server. MCP
//! reaches this path only after checking the existing terminal permission.
use super::*;
use tauri::Manager;

pub(crate) async fn call(app: &AppHandle, name: &str, arguments: Value) -> Result<Value> {
    let jobs = app
        .try_state::<ServerJobs>()
        .ok_or("Verification unavailable")?
        .inner()
        .clone();
    let operation = name.to_owned();
    tauri::async_runtime::spawn_blocking(move || jobs.check(&operation, arguments))
        .await
        .map_err(|_| "Verification unavailable")?
}

#[tauri::command]
pub async fn project_verification(
    app: AppHandle,
    operation: String,
    arguments: Value,
) -> std::result::Result<Value, String> {
    call(&app, &operation, arguments).await
}

impl ServerJobs {
    #[cfg(test)]
    pub(crate) fn check_for_test(&self, name: &str, args: Value) -> Result<Value> {
        self.check(name, args)
    }

    fn check(&self, name: &str, mut args: Value) -> Result<Value> {
        let workspace_id = args["workspaceId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Missing workspace ID")?
            .to_string();
        let machine = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH);
        match name {
            "verification_catalog" => {
                let workspace = self.queue.workspace(&workspace_id)?;
                let actions: Vec<_> = workspace
                    .common_actions
                    .iter()
                    .map(|a| json!({"id":a.id,"name":a.name}))
                    .collect();
                let root = Path::new(&workspace.project_path);
                if !root.is_absolute() || !root.is_dir() {
                    return Err("Workspace directory unavailable".into());
                }
                Ok(
                    json!({"workspaceId":workspace_id,"workspaceName":workspace.name,"projectPath":workspace.project_path,
                    "version":version(root),"system":machine,"actions":actions,
                    "paused":self.queue.stopping.load(Ordering::Acquire)}),
                )
            }
            "verification_plan" => {
                let action_id = args["actionId"]
                    .as_str()
                    .ok_or("Missing saved action")?
                    .to_owned();
                let mut plan = self.control(Request::Prepare {
                    workspace_id,
                    action_id,
                })?;
                plan["system"] = Value::String(machine);
                Ok(plan)
            }
            "verification_start" => {
                args["op"] = json!("enqueue");
                let req = serde_json::from_value(args).map_err(|_| "Invalid check request")?;
                self.control(req)
            }
            "verification_read" | "verification_manage" => {
                let id = args["id"].as_str().ok_or("Missing check ID")?.to_owned();
                let found = {
                    let db = self.queue.lock()?;
                    one(&db, &id)?
                };
                let Some((job, stamp)) = found.filter(|(j, _)| j.workspace_id == workspace_id)
                else {
                    return Err("Check not found in this workspace".into());
                };
                if name == "verification_manage" {
                    return self.control(match args["operation"].as_str() {
                        Some("cancel") => Request::Cancel { id },
                        Some("acknowledge") => Request::Acknowledge { id },
                        _ => return Err("Invalid check operation".into()),
                    });
                }
                let mut receipt = json!({"job":job,"system":machine});
                if args["includeLog"] == true {
                    receipt["log"] = self.control(Request::Log { id })?;
                }
                // A completed check never makes claims about a later checkout.
                if job.finished_at.is_some() {
                    match self.queue.plan(&workspace_id, &job.action_id) {
                        Ok(current) => {
                            receipt["unchanged"] = json!(current.stamp == stamp);
                            receipt["current"] = json!(current.version);
                        }
                        Err(_) => receipt["unchanged"] = json!(false),
                    }
                }
                Ok(receipt)
            }
            _ => Err("Unknown verification operation".into()),
        }
    }
}

#[cfg(test)]
mod tests;
