//! Explicit local groups of existing terminal members (ADR-020).
use super::*;
use std::collections::HashSet;

const MAX_GROUPS: usize = 12;

impl Core {
    pub fn save_launch_group(
        &self,
        workspace_id: &str,
        group_id: Option<&str>,
        name: &str,
        member_ids: Vec<String>,
    ) -> Result<String, String> {
        let name = validate_name(name)?;
        let existing = group_id.is_some();
        if let Some(id) = group_id {
            check_id(id)?;
        }
        let id = group_id.map_or_else(|| new_id("lg"), str::to_string);
        self.with_workspace(workspace_id, |w, _, _| {
            if w.staged_import {
                return Err("review this imported workspace first".into());
            }
            validate_members(w, &member_ids)?;
            let normalized = name.to_lowercase();
            if w.launch_groups
                .iter()
                .any(|g| g.id != id && g.name.to_lowercase() == normalized)
            {
                return Err("a launch group already has this name".into());
            }
            let next = LaunchGroup {
                id: id.clone(),
                name,
                member_ids,
            };
            if existing {
                let group = w
                    .launch_groups
                    .iter_mut()
                    .find(|g| g.id == id)
                    .ok_or("launch group not found")?;
                *group = next;
            } else {
                if w.launch_groups.len() >= MAX_GROUPS {
                    return Err(format!("at most {MAX_GROUPS} launch groups per workspace"));
                }
                w.launch_groups.push(next);
            }
            Ok(id)
        })
    }

    pub fn delete_launch_group(&self, workspace_id: &str, group_id: &str) -> Result<(), String> {
        check_id(group_id)?;
        self.with_workspace(workspace_id, |w, _, _| {
            let index = w
                .launch_groups
                .iter()
                .position(|g| g.id == group_id)
                .ok_or("launch group not found")?;
            w.launch_groups.remove(index);
            Ok(())
        })
    }

    pub fn run_launch_group(
        &self,
        workspace_id: &str,
        group_id: &str,
        expected_member_ids: &[String],
    ) -> Result<Vec<MemberOutcome>, String> {
        check_id(workspace_id)?;
        check_id(group_id)?;
        let member_ids = {
            let data = self.data.locked();
            let w = data
                .state
                .workspaces
                .iter()
                .find(|w| w.id == workspace_id)
                .ok_or("workspace not found")?;
            if w.staged_import {
                return Err("review this imported workspace first".into());
            }
            let group = w
                .launch_groups
                .iter()
                .find(|g| g.id == group_id)
                .ok_or("launch group not found")?;
            // Match the reviewed selection so a concurrent edit cannot make
            // an explicit click start a different group of members.
            if group.member_ids.as_slice() != expected_member_ids {
                return Err("launch group changed; review it again".into());
            }
            validate_members(w, &group.member_ids)?;
            group.member_ids.clone()
        };
        Ok(member_ids
            .into_iter()
            .map(|member_id| {
                // Existing sessions never get restarted by a group.
                let (outcome, reason) = if self
                    .sessions
                    .find_by_member(workspace_id, &member_id)
                    .is_some()
                {
                    ("existing", None)
                } else {
                    // All executable resolution and authorization remain in the
                    // existing PTY path, which revalidates each member and logs it.
                    match self.start_session(workspace_id, &member_id, 24, 80) {
                        Ok(_) => ("started", None),
                        Err(error) => ("denied", Some(error)),
                    }
                };
                MemberOutcome {
                    member_id,
                    outcome: outcome.into(),
                    reason,
                }
            })
            .collect())
    }
}

fn validate_members(w: &Workspace, ids: &[String]) -> Result<(), String> {
    if ids.is_empty() || ids.len() > MAX_MEMBERS {
        return Err(format!("choose between 1 and {MAX_MEMBERS} terminals"));
    }
    let mut seen = HashSet::new();
    for id in ids {
        check_id(id)?;
        if !seen.insert(id) {
            return Err("launch group contains a repeated member".into());
        }
        if !w
            .member(id)
            .is_some_and(|member| member.member_type.runs_in_pty())
        {
            return Err("choose terminal members from this workspace only".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(id: &str, kind: MemberType) -> Member {
        Member {
            id: id.into(),
            launcher_id: "fixture-launcher".into(),
            member_type: kind,
            title: None,
            authorized_fingerprint: None,
            authorized_at: None,
            auto_restart: false,
            detach_expected: false,
            added_at: 0,
            portable: None,
            color: None,
            start_dir: None,
            zoom: 0,
            launch: Default::default(),
        }
    }

    #[test]
    fn launch_group_members_must_be_unique_local_terminals() {
        let mut w = Workspace::new("ws-test".into(), "Fixture".into());
        w.members = vec![
            member("m-one", MemberType::Terminal),
            member("m-two", MemberType::LocalCommand),
            member("m-app", MemberType::ExternalApp),
        ];
        assert!(validate_members(&w, &["m-one".into(), "m-two".into()]).is_ok());
        assert!(validate_members(&w, &[]).is_err());
        assert!(validate_members(&w, &["m-missing".into()]).is_err());
        assert!(validate_members(&w, &["m-app".into()]).is_err());
        assert!(validate_members(&w, &["m-one".into(), "m-one".into()]).is_err());
    }

    #[test]
    fn saved_launch_groups_reopen_and_do_not_bypass_native_policy() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let config = dir.path().join("config");
        let (ws, group) = {
            let core = Core::new(state.clone(), config.clone());
            let ws = core.create_workspace("Fixture").unwrap();
            core.with_workspace(&ws, |w, _, _| {
                w.members = vec![
                    member("m-one", MemberType::Terminal),
                    member("m-two", MemberType::LocalCommand),
                    member("m-external", MemberType::ExternalApp),
                ];
                Ok(())
            })
            .unwrap();
            assert!(core
                .save_launch_group(&ws, None, "External", vec!["m-external".into()])
                .is_err());
            let group = core
                .save_launch_group(&ws, None, "Run tests", vec!["m-one".into()])
                .unwrap();
            assert!(core
                .save_launch_group(&ws, None, "run tests", vec!["m-two".into()])
                .is_err());
            (ws, group)
        };
        let core = Core::new(state, config);
        assert_eq!(core.workspaces().0[0].launch_groups[0].id, group);
        assert!(core
            .run_launch_group(&ws, &group, &["m-two".into()])
            .is_err());
        let outcomes = core
            .run_launch_group(&ws, &group, &["m-one".into()])
            .unwrap();
        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0].member_id, "m-one");
        assert_eq!(outcomes[0].outcome, "denied");
        assert!(!core.backup_text(false).unwrap().contains("Run tests"));
        core.remove_member(&ws, "m-one").unwrap();
        assert!(core.workspaces().0[0].launch_groups.is_empty());
        assert!(core
            .run_launch_group(&ws, &group, &["m-one".into()])
            .is_err());
    }
}
