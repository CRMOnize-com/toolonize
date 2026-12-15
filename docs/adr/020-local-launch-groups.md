# ADR-020: Explicit, local launch groups

Status: Proposed

A launch group is a local, named set of existing terminal member IDs in one workspace. The Rust core owns validation and persistence through the existing atomic workspace store. The settings and commands that those members may already use are never copied into a group.

A group runs only after an explicit review and Start action. The core compares the confirmed ordered IDs against the current group; a changed selection is rejected. It rejects staged workspaces, foreign members, and external apps, and calls the existing, audited PTY start path separately for each eligible member. An existing session is skipped, even if stopped. Group execution cannot change a workspace's automatic startup policy and does not automatically restart sessions.

Profiles are machine-local in this iteration: portable export, full backup, imports, duplicates and templates do not carry them. Removing a member removes its references and drops emptied groups. Older persisted workspaces load with no groups.
