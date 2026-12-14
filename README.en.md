# dsh-task-hub

[简体中文](README.md) · **English**

A task hub for DSH: reads the requirements and tasks assigned to you from **TAPD / ZenTao**. You can dispatch a task on a named branch or prepare a requirement draft in a new session under the selected project.

Click anywhere on a board card to open a read-only detail sheet on the right. It shows the description, attachments and comments on the left, basic fields (status, iteration, app, module, owner, developers, dates, effort, CC, parent) on the right. Viewing details leaves TAPD and ZenTao unchanged. Use the top-right controls to sync the requirement, open the source, dispatch an agent, or start a new session. Use the TAPD, ZenTao, and **All sources** tabs. Active ZenTao requirements are grouped by development stage. The **All** filter shows empty columns for TAPD project statuses and for the ZenTao stages or statuses of the selected scope. Use **Search** in the top right to find tasks by ID, parent ID, or title. The panel refreshes tracker data every 90 seconds while visible.

## 33-second demo

[![Animated Task Hub preview: TAPD and ZenTao boards, quick search, and agent dispatch](deliverables/dsh-task-hub-v3-preview.webp)](deliverables/dsh-task-hub-apple-v3.mp4)

[Watch the full video (1080p MP4)](deliverables/dsh-task-hub-apple-v3.mp4) · The demo uses sample tasks.

## Install

```sh
dsh plugin --profile web add github:handsomeboy65/dsh-task-hub
```

Restart `dsh web` afterwards — "Task Hub" appears in the sidebar. On desktop, install it from **Settings → Plugins** inside the app.

Requires DSH 0.2.1 or newer. Once the package is on npm, `dsh plugin --profile web add dsh-task-hub` does the same thing.

## New session (no branch)

Choose **New session** in the top right of the detail sheet, then select a project (a DSH workspace). Task Hub puts the requirement text, related attachments, and inline screenshots into a new session draft for you to review and send. TAPD also includes accessible parent and root requirement attachments. Reopening an unsent draft can restore its attachments. Use **Dispatch agent** to prepare a branch or worktree.

Task Hub never deletes draft attachments on its own. The storage preview is a read-only inventory that marks versions eligible for cleanup; there is no scheduled cleanup yet, so reclaim the space under `~/.dsh/task-hub/drafts` manually if needed.

If there are no projects yet, add a workspace from the DSH sidebar first.

## The branch name is typed by hand

The dispatch dialog asks for a **complete branch name** (for example `feature/order-export`). The plugin does not derive `issue_<id>` from the work item and does not append any suffix. The name is validated with `git check-ref-format --branch`; an invalid name fails immediately.

## First-time configuration

Click **Settings** in the top-right corner of the panel, pick a source at the top, then fill in that source's fields.

### TAPD

| Field | Meaning |
| --- | --- |
| Authentication | Token, or API account + password |
| API account / password | TAPD open platform → personal settings → API account. This is not your login password. |
| Assignee | Filters stories by assignee; leave blank to use the TAPD account itself |
| Project ID | The TAPD project's `workspace_id`, comma-separated; "Fetch projects" lets you pick |
| Nick | Used when fetching the project list; may be left blank |

### ZenTao

| Field | Meaning |
| --- | --- |
| ZenTao URL | For example `https://zentao.example.com`; `/api.php/v1` is appended automatically |
| Account / password | Your ZenTao login; the password is written only to DSH credentials |
| Scope | `Product` reads product stories, `Project` reads tasks under the project's executions |
| Product / Project | Select multiple entries from the list or enter comma-separated IDs |

ZenTao exposes no "assigned to me" endpoint, so the plugin logs in for a token first and then filters by the current account locally.

Credentials are written to DSH `credentials` (they can also come from the environment variables `TAPD_API_USER` / `TAPD_API_TOKEN` / `TAPD_API_PASSWORD` / `ZENTAO_PASSWORD`). No secret is ever written into the plugin's data files.

### General

| Field | Meaning |
| --- | --- |
| Default workspace | The DSH workspace preselected when dispatching (e.g. TMS2.0) |
| Base branch | Leave blank to detect `origin/HEAD` |
| Dispatch checkout | Uses Smart Checkout in the selected workspace by default. Select **Use a separate worktree** to create `.dsh-worktrees/<repo>-<branch>` next to the repository |
| Hide completed | The list shows only open items by default |

## Dispatch flow

1. The panel lists items whose assignee is you, newest first, filterable by Open / Done / All. For TAPD stories the **App** custom field (e.g. `德速TMS2.0客户端`) gets its own column ahead of the ID; multiple apps stack as separate tags, and the column is dropped entirely when the source has no app field.
2. Click a task card, then choose **Dispatch agent** in the top right of the detail sheet.
3. For tasks with a linked session, choose **Continue conversation** or **New conversation**. Continuing opens a linked session in its current workspace and prepares the latest task draft. Existing composer content is preserved. A new conversation reuses the task branch. If the original workspace is on another branch, the plugin uses an existing worktree for the task branch or prepares one. For the first dispatch, select the workspace, enter the branch name, and choose the worktree and base branch.

   Extra instructions are appended after the generated brief (title, description, attachments, screenshots) under `【补充要求】`; they never replace the story text.
4. After confirming the first dispatch, the plugin runs these steps in order.
   - `git worktree add -b <branch>` (or `checkout -b` in place);
   - creates (or reuses) a DSH workspace on the worktree/repository and starts a session;
   - writes the title, source link, parent requirement and associated app (when present), full description, and reference assets into the new session's **composer draft**; sections are separated by plain-text labels such as `【需求内容】` and `【参考资料】` because the composer does not render Markdown; management fields such as assignee, status, priority, iteration, and dates are omitted. Descriptions are not truncated; missing descriptions prompt the agent to read reference assets and clarify the goal;
   - TAPD items bring their attachments (including parent/root stories) and description screenshots; ZenTao fetches item details, inline ZenTao images, and attachments. Those attachments are staged as draft attachments on the composer as well;
   - renames the session to `<branch> · <title>` and jumps to it.
   **Nothing is sent automatically**: once the session opens, the brief and its attachments sit in the composer, and you send when you are ready.
5. The panel refreshes the branch and session status once a minute. Temporary lookup failures show **Status unavailable**, and an incomplete draft can be retried in its original session.

**Open session** in the detail sheet returns to the latest linked conversation and restores an unsent draft. When a session is reopened with draft text but no attachment chips, the plugin reattaches that requirement’s files and screenshots to the composer; it never sends them automatically. After creating a new conversation, the previous conversation remains available under **Continue conversation**.

## Data and failure modes

- Settings: `~/.dsh/task-hub/settings.json`; dispatch records: `~/.dsh/task-hub/state.json`.
- Records are keyed by `source:id` (e.g. `zentao:task-31`), so items from different systems that share an ID never overwrite each other. Older TAPD records keep working under their original IDs.
- In-place dispatch uses Smart Checkout by default. A clean workspace is required when Smart Checkout is disabled.
- Dispatch saves the session record before preparing a draft or sending a prompt. Choose **Retry draft** in the detail sheet if draft preparation fails. Legacy direct-send retries reuse the original session and prompt request ID.
- An existing worktree of the same name sitting on another branch is reported as a conflict — it is never force-changed.
- All sources can show results from one tracker when the other tracker fails. The panel also reports individual TAPD project failures.

## Development

```bash
npm test     # Pure functions, git flow, dispatch, client rendering, both source adapters
```

After changing the code, an installed bundle needs a DSH restart to load the new JS generation (the first load at install time can go through HMR).

## Limitations

- TAPD covers requirements (stories) only — no tasks, no bugs. ZenTao reads product stories or per-execution tasks, no bugs.
- Nothing is written back to the source system (no status changes, no comments).
- The plugin does not plan for the agent; after dispatch, the agent in the session plans and implements on its own.
