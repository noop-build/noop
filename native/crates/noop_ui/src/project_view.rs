//! Desktop's active project over the desktop bridge: which project main has selected
//! (`desktop:get-workspace-status`, `desktop:workspace-status-changed`), the project switch when a
//! chat opens (`openChatInProject` in `packages/desktop/src/shared/open-chat.ts`, local projects
//! only: `desktop:bots-ensure-project`, `desktop:select-workspace`), and the active project's
//! uncommitted file count for the attention card (`useOrchestrationState`'s
//! `workspace.gitStatus(activeProjectId)`).

use gpui::Context;
use serde_json::{Value, json};

use crate::NoopApp;

#[derive(Default)]
pub struct DesktopProject {
    /// main's selected projectId.
    pub active: Option<String>,
    /// `gitStatus.dirtyCount` of the active project (0 while unknown or on error).
    pub dirty_count: usize,
}

/// `isDesktopProjectId`: the projectIds Desktop's catalog holds.
pub fn is_desktop_project_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty() && b.len() <= 64 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `openChatInProject`'s choice: the project to select before the chat, if any.
pub fn project_to_select(owner: &str, bot_project: Option<&str>, current: Option<&str>) -> Option<String> {
    let project = if is_desktop_project_id(owner) { Some(owner) } else { bot_project.or(current) };
    project.filter(|p| Some(*p) != current).map(str::to_string)
}

impl NoopApp {
    pub(crate) fn load_desktop_project(&mut self, cx: &mut Context<Self>) {
        self.ensure_desktop_events(cx);
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:get-workspace-status", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(status) = result {
                    this.apply_workspace_status(&status, cx);
                }
            });
        });
        self._tasks.push(task);
    }

    /// A `DesktopWorkspaceStatus` (an answer or `desktop:workspace-status-changed`): a new
    /// active project re-reads its git status.
    pub(crate) fn apply_workspace_status(&mut self, status: &Value, cx: &mut Context<Self>) {
        let Some(id) = status["projectId"].as_str().filter(|id| !id.is_empty()) else { return };
        if self.desktop_project.active.as_deref() == Some(id) {
            return;
        }
        self.desktop_project.active = Some(id.to_string());
        self.desktop_project.dirty_count = 0;
        let (host, project) = (self.host.clone(), id.to_string());
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:workspace-git-status", vec![json!(project)]).await;
            let _ = this.update(cx, |this, cx| {
                if this.desktop_project.active.as_deref() == Some(project.as_str()) {
                    this.desktop_project.dirty_count = result.ok().and_then(|v| v["dirtyCount"].as_f64()).map(|n| n.max(0.).floor() as usize).unwrap_or(0);
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
        cx.notify();
    }

    /// `openChatInProject` for a local chat: lists the bot's folder as a project, then selects the
    /// chat's project when it is not the current one. The chat itself opens at once.
    pub(crate) fn open_chat_in_project(&mut self, thread_id: &str, cx: &mut Context<Self>) {
        if !self.caps().desktop_workspace {
            return;
        }
        let Some(chat) = self.sidebar.chat(thread_id) else { return };
        let owner = chat.project_id.clone();
        let bot_id = self.sidebar.bot(&chat.bot_id).map(|b| b.bot_id.clone());
        let current = self.desktop_project.active.clone();
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let bot_project = match bot_id {
                Some(bot_id) => host.desktop_invoke("desktop:bots-ensure-project", vec![json!(bot_id)]).await.ok().and_then(|v| v["projectId"].as_str().map(str::to_string)),
                None => None,
            };
            let Some(project) = project_to_select(&owner, bot_project.as_deref(), current.as_deref()) else { return };
            if let Ok(status) = host.desktop_invoke("desktop:select-workspace", vec![json!(project)]).await {
                let _ = this.update(cx, |this, cx| this.apply_workspace_status(&status, cx));
            }
        });
        self._tasks.push(task);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // open-chat.test.ts: a cwd: ref is not a Desktop projectId; legacy cwd: chats open in their
    // bot's project, else the current one; a chat already in the current project selects nothing.
    #[test]
    fn project_choice_matches_open_chat() {
        let cwd = "cwd:2f55736572732f6d65";
        assert!(is_desktop_project_id("local-ff595f729991") && !is_desktop_project_id(cwd));
        assert_eq!(project_to_select(cwd, Some("local-bot-ui-polish"), Some("local-ff595f729991")).as_deref(), Some("local-bot-ui-polish"));
        assert_eq!(project_to_select(cwd, None, Some("local-ff595f729991")), None);
        assert_eq!(project_to_select("local-bot-helper", Some("local-bot-helper"), Some("local-ff595f729991")).as_deref(), Some("local-bot-helper"));
        assert_eq!(project_to_select("local-ff595f729991", None, Some("local-ff595f729991")), None);
    }
}
