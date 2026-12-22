//! Headless snapshot script calls (`noop_native_snapshot --script`, `"call": "bridge.<name>"`) for the
//! desktop bridge sections: Connectors, Unified Skills, Updates, Mobile, Vault, onboarding, the
//! Product Tour, the account and the desktop project. Arguments avoid the
//! names of other step kinds (`key`, `type`, `move`, ...), which `run_step` matches first.

use gpui::{Context, Window};
use serde_json::Value;

use crate::{NoopApp, connectors_model::WorkspaceChange, connectors_view::Block, vault_model as vault};

impl NoopApp {
    pub fn bridge_script_call(&mut self, name: &str, step: &Value, window: &mut Window, cx: &mut Context<Self>) {
        let arg = |k: &str| step[k].as_str().unwrap_or("").to_string();
        let on = step["on"].as_bool().unwrap_or(true);
        match name {
            // Connectors.
            "openConnector" => {
                let id = self.settings.connectors.list.as_ref().and_then(|l| l.servers.iter().find(|s| s.name == arg("name"))).map(|s| s.id.clone()).expect("connector name");
                self.open_connector(id, window, cx);
            }
            "connectorsBack" => self.close_connector(cx),
            "refreshConnectors" => self.refresh_connectors(cx),
            "openAddConnector" => self.open_add_connector(window, cx),
            "closeAddConnector" => self.close_add_connector(cx),
            "addCatalog" => self.show_add_form(crate::connectors_model::catalog_draft(&arg("value")), window, cx),
            "setAddField" => self.set_add_field(&arg("field"), &arg("value"), window, cx),
            "addRow" => self.add_kv_row(if arg("block") == "page" { Block::Page } else { Block::Add }, window, cx),
            "submitAdd" => self.submit_add_connector(cx),
            "readPaste" => self.read_connector_paste(cx),
            "addPicked" => self.add_picked_connectors(cx),
            "moveConnector" => self.ask_move_connector(arg("row")),
            "moveAll" => self.ask_move_all_connectors(),
            "copyConnector" => self.run_connector_row("copy", arg("row"), cx),
            "connectorAgent" => {
                let agent = crate::connectors_model::McpAgent { id: arg("agent"), name: arg("agentName") };
                self.set_connector_agent(agent, on, cx);
            }
            "connectorWorkspace" => self.set_connector_workspaces(WorkspaceChange::Key { key: arg("workspace"), on }, cx),
            "connectorLater" => self.set_connector_workspaces(WorkspaceChange::Later(on), cx),
            "connectorShared" => self.set_connector_shared(on, cx),
            "connectorSignIn" => {
                let server = self.settings.connectors.list.as_ref().and_then(|l| l.servers.iter().find(|s| s.name == arg("name"))).cloned().expect("connector name");
                self.start_mcp_sign_in(server.id, server.name, cx);
            }
            "connectorSignOut" => self.sign_out_connector(cx),
            "setPageField" => self.set_page_field(&arg("field"), &arg("value"), window, cx),
            "saveConnectorBlock" => self.save_connector_block(cx),
            "saveConnectorName" => self.save_connector_name(cx),
            "removeConnector" => self.ask_remove_connector(),
            // Unified Skills.
            "syncSkills" => self.sync_skills(cx),
            "skillsQuery" => self.set_skills_query(&arg("value"), window, cx),
            // Updates.
            "checkUpdates" => self.check_for_updates(cx),
            // What `start` loads (the snapshot does not run `start`).
            "loadUpdates" => self.load_updates(cx),
            // Mobile.
            "pairPhone" => self.mobile_call("pairing", "desktop:mobile-companion-create-offer", Vec::new(), cx),
            "removeDevice" => self.mobile_call("removing", "desktop:mobile-companion-remove-device", vec![Value::String(arg("device"))], cx),
            "copyPairing" => self.copy_pairing_code(cx),
            // Vault.
            "openVault" => self.open_vault(cx),
            "closeVault" => self.close_vault(cx),
            "vaultFilter" => {
                let value = arg("value");
                self.settings.vault.filter = vault::KINDS.iter().copied().find(|k| *k == value);
                cx.notify();
            }
            "vaultAdd" => {
                let kind = vault::KINDS.iter().copied().find(|k| *k == arg("kind")).expect("vault kind");
                self.open_vault_editor(kind, None, window, cx);
            }
            "vaultEdit" => {
                let item = self.settings.vault.items.as_ref().and_then(|items| items.iter().find(|i| i.id == arg("id"))).cloned().expect("vault item");
                let kind = vault::KINDS.iter().copied().find(|k| *k == item.kind).unwrap_or("env");
                self.open_vault_editor(kind, Some(item), window, cx);
            }
            "vaultDetail" => self.open_vault_detail(arg("id"), cx),
            "vaultLink" => {
                self.settings.vault.view = Some(crate::desktop_sections_view::VaultView::Link);
                cx.notify();
            }
            "vaultField" => self.set_vault_field(&arg("field"), &arg("value"), window, cx),
            "vaultSave" => self.save_vault_item(cx),
            "vaultRevoke" => self.revoke_vault_access(arg("agent"), (arg("scope") == "totp").then_some("totp"), window, cx),
            "vaultCopyEnv" => self.copy_vault_env(cx),
            "vaultBack" => self.vault_back(cx),
            // Onboarding, Product Tour, account and project (what `start()` loads with the bridge).
            "loadAppearance" => self.load_appearance(cx),
            "onboardingTheme" => self.onboarding_choose_theme(crate::theme::ThemeId::parse(&arg("value")).expect("theme name"), cx),
            "onboardingContinue" => self.onboarding_continue(cx),
            "onboardingBack" => self.onboarding_back(cx),
            "onboardingToggleAgent" => self.onboarding_toggle_agent(arg("agent"), cx),
            "onboardingToggleMemory" => self.onboarding_toggle_memory(cx),
            "onboardingFinish" => self.onboarding_finish(cx),
            "openTour" => self.open_tour(cx),
            // The tour card's Next / Back once its target shows (clicks are coordinate-bound).
            "tourStep" => {
                self.tour.index = step["index"].as_u64().unwrap_or(0) as usize;
                cx.notify();
            }
            "closeTour" => self.close_tour(cx),
            "loadAuth" => self.load_auth(cx),
            "openAccount" => self.open_account(cx),
            "signIn" => self.auth_call("desktop:open-login", cx),
            "signOut" => self.auth_call("desktop:sign-out", cx),
            "loadDesktopProject" => self.load_desktop_project(cx),
            "loadAgentAccounts" => self.load_agent_accounts(cx),
            "chooseAccount" => self.choose_account(Some(arg("account")), cx),
            "openChatInProject" => self.open_chat_in_project(&arg("thread"), cx),
            other => panic!("unknown bridge call {other}"),
        }
        cx.notify();
    }
}
