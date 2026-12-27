use serde_json::{json, Value};

use super::McpSettings;

pub fn catalog() -> Vec<Value> {
    serde_json::from_str(include_str!("tools.json")).expect("the bundled MCP catalog must be valid")
}

pub fn allowed(tool: &Value, settings: &McpSettings) -> bool {
    match tool["group"].as_str() {
        Some("workspace") => settings.terminal_access || settings.task_access,
        Some("terminal") => settings.terminal_access,
        Some("task") => settings.task_access,
        Some("settings") => settings.settings_access,
        _ => false,
    }
}

pub fn list(settings: &McpSettings) -> Value {
    let tools: Vec<Value> = catalog()
        .into_iter()
        .filter(|tool| allowed(tool, settings))
        .map(|mut tool| {
            tool.as_object_mut().unwrap().remove("group");
            tool
        })
        .collect();
    json!({ "tools": tools })
}

/// The catalog uses flat objects with primitive values and string arrays. Reject unknown fields
/// before a request reaches the desktop, so extra fields cannot become privileged service arguments.
pub fn validate_arguments(schema: &Value, arguments: &Value) -> Result<(), String> {
    let object = arguments
        .as_object()
        .ok_or("Tool arguments must be an object")?;
    let properties = schema["properties"].as_object().unwrap();
    for required in schema["required"].as_array().unwrap() {
        let name = required.as_str().unwrap();
        if !object.contains_key(name) {
            return Err(format!("Missing argument: {name}"));
        }
    }
    for (name, value) in object {
        let field = properties
            .get(name)
            .ok_or_else(|| format!("Unknown argument: {name}"))?;
        validate_field(name, field, value)?;
    }
    Ok(())
}

fn validate_field(name: &str, field: &Value, value: &Value) -> Result<(), String> {
    if field["type"].as_str() == Some("array") {
        let items = value
            .as_array()
            .ok_or_else(|| format!("Invalid argument: {name}"))?;
        if field["maxItems"]
            .as_u64()
            .is_some_and(|max| items.len() as u64 > max)
        {
            return Err(format!("Invalid argument: {name}"));
        }
        let item_schema = &field["items"];
        if item_schema["type"].as_str() != Some("string") {
            return Err(format!("Invalid argument: {name}"));
        }
        for item in items {
            validate_field(name, item_schema, item)?;
        }
        return Ok(());
    }
    let correct_type = match field["type"].as_str() {
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.as_i64().is_some(),
        _ => false,
    };
    let length = value.as_str().map(|s| s.chars().count() as u64);
    let number = value.as_i64();
    if !correct_type
        || field["enum"]
            .as_array()
            .is_some_and(|items| !items.contains(value))
        || field["minLength"]
            .as_u64()
            .zip(length)
            .is_some_and(|(min, len)| len < min)
        || field["maxLength"]
            .as_u64()
            .zip(length)
            .is_some_and(|(max, len)| len > max)
        || field["minimum"]
            .as_i64()
            .zip(number)
            .is_some_and(|(min, n)| n < min)
        || field["maximum"]
            .as_i64()
            .zip(number)
            .is_some_and(|(max, n)| n > max)
    {
        return Err(format!("Invalid argument: {name}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_filter_the_catalog() {
        let settings = McpSettings {
            task_access: false,
            settings_access: false,
            ..Default::default()
        };
        let list = list(&settings);
        assert_eq!(list["tools"].as_array().unwrap().len(), 20);
        for tool in list["tools"].as_array().unwrap() {
            assert!(tool.get("group").is_none());
        }
    }

    #[test]
    fn project_tools_respect_terminal_permissions_and_allow_direct_common_action_creation() {
        let catalog = catalog();
        assert!(!catalog
            .iter()
            .any(|tool| tool["name"] == "common_action_confirm"));
        let settings = McpSettings {
            terminal_access: false,
            ..Default::default()
        };
        for tool in catalog.iter().filter(|tool| {
            tool["name"].as_str().is_some_and(|name| {
                name.starts_with("common_action_") || name.ends_with("preview_open")
            })
        }) {
            assert!(!allowed(tool, &settings));
        }

        let proposal = catalog
            .iter()
            .find(|tool| tool["name"] == "common_action_propose")
            .unwrap();
        assert!(validate_arguments(
            &proposal["inputSchema"],
            &json!({ "workspaceId": "w", "actionsJson": "[]" })
        )
        .is_ok());
        assert!(validate_arguments(
            &proposal["inputSchema"],
            &json!({ "workspaceId": "w", "requestId": "req-1", "actionsJson": "[]" })
        )
        .is_ok());
        assert!(validate_arguments(
            &proposal["inputSchema"],
            &json!({ "workspaceId": "w", "requestId": "", "actionsJson": "[]" })
        )
        .is_err());

        let create = catalog
            .iter()
            .find(|tool| tool["name"] == "common_action_create")
            .unwrap();
        assert!(validate_arguments(
            &create["inputSchema"],
            &json!({
                "workspaceId": "w",
                "name": "Dev server",
                "command": "npm run dev",
                "workingDirectory": "./web",
                "category": "develop",
                "environmentJson": "{\"PORT\":\"4300\"}",
                "pinned": true
            })
        )
        .is_ok());
        assert!(validate_arguments(
            &create["inputSchema"],
            &json!({ "workspaceId": "w", "actionsJson": "[{\"name\":\"Dev\",\"command\":\"npm run dev\"}]" })
        )
        .is_ok());
        assert!(validate_arguments(
            &create["inputSchema"],
            &json!({ "workspaceId": "w", "name": "Dev", "command": "npm run dev", "category": "invalid" })
        )
        .is_err());
        assert!(validate_arguments(
            &create["inputSchema"],
            &json!({ "workspaceId": "w", "terminalId": "t1" })
        )
        .is_err());

        let update = catalog
            .iter()
            .find(|tool| tool["name"] == "common_action_update")
            .unwrap();
        assert!(validate_arguments(
            &update["inputSchema"],
            &json!({
                "workspaceId": "w",
                "actionId": "act-1",
                "name": "Dev server v2",
                "command": "pnpm dev",
                "workingDirectory": "./apps/web",
                "description": "",
                "category": "develop",
                "environmentJson": "{}",
                "pinned": false
            })
        )
        .is_ok());
        assert!(validate_arguments(
            &update["inputSchema"],
            &json!({ "workspaceId": "w", "name": "Missing id" })
        )
        .is_err());
        assert!(validate_arguments(
            &update["inputSchema"],
            &json!({ "workspaceId": "w", "actionId": "act-1", "category": "invalid" })
        )
        .is_err());
        assert!(validate_arguments(
            &update["inputSchema"],
            &json!({ "workspaceId": "w", "actionId": "act-1", "terminalId": "t1" })
        )
        .is_err());
    }

    #[test]
    fn verification_requires_terminal_access_and_only_accepts_a_saved_plan() {
        let catalog = catalog();
        let mut settings = McpSettings {
            terminal_access: false,
            task_access: true,
            settings_access: true,
            ..Default::default()
        };
        for name in [
            "verification_catalog",
            "verification_plan",
            "verification_start",
            "verification_read",
            "verification_manage",
        ] {
            let tool = catalog.iter().find(|tool| tool["name"] == name).unwrap();
            settings.terminal_access = false;
            assert!(!allowed(tool, &settings), "{name}");
            settings.terminal_access = true;
            assert!(allowed(tool, &settings), "{name}");
        }
        let start = catalog
            .iter()
            .find(|tool| tool["name"] == "verification_start")
            .unwrap();
        let schema = &start["inputSchema"];
        let request = json!({
            "workspaceId":"w", "actionId":"saved", "stamp":"a".repeat(64),
            "id":"request-01", "timeoutSeconds":60
        });
        assert!(validate_arguments(schema, &request).is_ok());
        for (field, value) in [
            ("command", json!("echo other")),
            ("environment", json!({})),
            ("workingDirectory", json!(".")),
            ("timeoutSeconds", json!(0)),
            ("timeoutSeconds", json!(7201)),
            ("stamp", json!("short")),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(validate_arguments(schema, &invalid).is_err(), "{field}");
        }
    }

    #[test]
    fn invalid_arguments_cannot_reach_the_desktop() {
        let tool = catalog()
            .into_iter()
            .find(|tool| tool["name"] == "terminal_write")
            .unwrap();
        let schema = &tool["inputSchema"];
        assert!(
            validate_arguments(schema, &json!({"terminalId":"t","data":"hi","submit":true}))
                .is_ok()
        );
        for args in [
            json!({}),
            json!({"terminalId":"t","data":1}),
            json!({"terminalId":"t","data":"hi","apiKey":"secret"}),
            json!({"terminalId":"","data":"hi"}),
        ] {
            assert!(validate_arguments(schema, &args).is_err());
        }
    }

    #[test]
    fn task_create_validates_account_and_mcp_profile_arrays() {
        let tool = catalog()
            .into_iter()
            .find(|tool| tool["name"] == "task_create")
            .unwrap();
        let schema = &tool["inputSchema"];
        assert!(validate_arguments(
            schema,
            &json!({
                "workspaceId": "w1",
                "projectId": "p1",
                "title": "Plan",
                "agentType": "antigravity",
                "accountProfileId": "acc-1",
                "mcpProfileIds": ["mcp-fleet", "mcp-db"]
            })
        )
        .is_ok());
        for bad in [
            json!({"workspaceId":"w1","projectId":"p1","title":"t","agentType":"claude","mcpProfileIds":"not-array"}),
            json!({"workspaceId":"w1","projectId":"p1","title":"t","agentType":"claude","mcpProfileIds":[""]}),
            json!({"workspaceId":"w1","projectId":"p1","title":"t","agentType":"claude","mcpProfileIds":[123]}),
            json!({"workspaceId":"w1","projectId":"p1","title":"t","agentType":"claude","accountProfileId":""}),
        ] {
            assert!(validate_arguments(schema, &bad).is_err());
        }
    }

    #[test]
    fn catalog_enums_never_contain_empty_strings() {
        fn assert_no_empty_enum(schema: &Value, path: &str) {
            if let Some(items) = schema.get("enum").and_then(Value::as_array) {
                for (index, item) in items.iter().enumerate() {
                    assert_ne!(
                        item.as_str(),
                        Some(""),
                        "{path}.enum[{index}] must not be empty"
                    );
                }
            }
            if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
                for (name, property) in properties {
                    assert_no_empty_enum(property, &format!("{path}.properties[{name}]"));
                }
            }
            if let Some(items) = schema.get("items") {
                assert_no_empty_enum(items, &format!("{path}.items"));
            }
        }

        for tool in catalog() {
            let name = tool["name"].as_str().unwrap_or("unknown");
            assert_no_empty_enum(&tool["inputSchema"], name);
        }

        let update = catalog()
            .into_iter()
            .find(|tool| tool["name"] == "model_profile_update")
            .unwrap();
        let schema = &update["inputSchema"];
        assert!(validate_arguments(
            schema,
            &json!({
                "profileId": "model",
                "claudeEffort": "default",
                "codexReasoningEffort": "default"
            })
        )
        .is_ok());
        assert!(validate_arguments(
            schema,
            &json!({"profileId": "model", "claudeEffort": ""})
        )
        .is_err());
        assert!(validate_arguments(
            schema,
            &json!({"profileId": "model", "codexReasoningEffort": ""})
        )
        .is_err());
    }
}
