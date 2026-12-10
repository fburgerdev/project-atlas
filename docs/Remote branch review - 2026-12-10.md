# Atlas remote branch review · 10 December 2026

All 17 non-main branches were retained. Main was `2cb630c0c7f89b5056f5164cb46fe433d88d580e`. Repeated live listings returned the same refs and tips. GitHub listed zero open pull requests.

The history column counts main-only/branch-only commits. The patch column counts unmatched/matching non-merge commits against main using `git cherry`. A patch count alone cannot establish whether a squash or rewrite preserved a feature. Use evidence from local branch tracking and worktree checkouts to protect in-use branches. “Unknown” means a matching checkout or open PR did not establish ownership. None was confirmed inactive.

| Remote branch | Verified tip | History | Patches | Use evidence | Disposition and reason |
| --- | --- | ---: | ---: | --- | --- |
| `claude/complete-atlas-full-suite-101e` | `947e36bb6732593821d4b5243914c7f7d882d4bb` | 12/1 | 1/0 | Unknown | Only adds `atlas-suite.pid`. Omit this runtime file from integration. Confirm the test job has finished before cleanup. |
| `claude/document-integrated-chronos-6212` | `5fa8a2aed42f4b991a88508f457031c46cfd2de2` | 55/17 | 10/0 | Unknown | Chronos integration and writer README. Same entire tree as `966bfc2`, distinct commit history. Retain both until one tested integration reaches main. |
| `claude/finish-existing-chronos-merge-5dcd` | `966bfc2414b169dae76fa82518b0017d14eb2beb` | 55/17 | 10/0 | Unknown | Same tree as `5fa8a2a`, including its README. Select one through the Chronos owner. |
| `claude/hestia-outbox-approvals-e610` | `eb8350e188fda49975775215c9065124c0d9270d` | 30/5 | 4/0 | Checked out | Outbox approval docs and three test fixes for credentials, lease cleanup and dashboard capture. Leave with owner. |
| `claude/ktesios-app-and-file-browser-bd38` | `fa2bf035660565bbae1aecb5eed88c51446f0b81` | 6/3 | 3/0 | Checked out | Browser, owner identity and hard-link handling. All three patches match the combined storage branch. |
| `claude/ktesios-file-storage-9afd` | `f59096090d201b96be9afae68694ed85d1e082b4` | 28/5 | 5/0 | Checked out | Combined Ktesios implementation. Five patch matches across the browser, private-folder and Hestia-save branches. Coordinate a single tested integration. |
| `claude/mnemo-in-project-atlas-bc95` | `4dba3eb34de6b93976874ecd0c7839d02602ecad` | 6/1 | 1/0 | Checked out | Echo export and Mnemo viewer across 21 files. Leave with owner. |
| `claude/project-atlas-app-views-8090` | `67732fc3d4f93cdba01b1fd99153db1581cae666` | 30/4 | 3/0 | Checked out | Atlas workspace identification, Chronos launch checks, app views and fixture timing. Leave with owner. |
| `claude/repair-bringing-the-brain-up-to-date-b8bf` | `8c70f795a6a767db392de1d8c808fda16b483920` | 28/1 | 1/0 | Local branch 23 ahead | OpenSSL read retry and regression test. Local reconciliation at `120e515` includes the remote tip. Preserve the repair workflow. |
| `claude/resolve-final-merge-checks-d0c9` | `07f745007866e02841365c8d6bb0fd2bc93bc692` | 28/24 | 15/0 | Checked out | Includes the Mnemo stack tip plus fixture and headless dashboard reconciliation. Keep with its integration thread. |
| `claude/save-hestia-files-to-ktesios-ef2a` | `c32c148c877da7eeb0326aead97ad5c33fb27620` | 6/1 | 1/0 | Checked out | Hestia artifact version saving. Patch matches the combined storage branch. |
| `claude/versioned-private-folder-a07d` | `ba0a00ff4e488b84a00e3996a01fcf39b5dfabd1` | 6/1 | 1/0 | Checked out | Versioned personal folder and crash recovery. Patch matches the combined storage branch. |
| `stack/chronos-development-adaf` | `a06aef1adc3f1403de917950f52bec672e27ed70` | 55/16 | 9/0 | Related branches | Calendar views, Google reconciliation and Hestia integration. Both Chronos README branches descend from this tip. |
| `stack/contracts-between-atlas-apps-82af-3` | `558422d7b472ade0c4b4ede8eaa869413d073dce` | 30/12 | 6/0 | Local branch 3 ahead | Hermes processing history, dashboard and runner/lease fixtures. Local integration at `a6d1851` includes this tip. |
| `stack/ktesios-file-storage-9afd` | `42b272e6265a2ca090ebe7f0e7f282188b630b4f` | 6/0 | 0/0 | Related checked-out storage thread | Already preserved as the first parent of main commit `2cb630c`. Cleanup candidate once the stack owner releases it. |
| `stack/mnemo-in-project-atlas-bc95` | `301fd77e49bc191bddac8e1e6d70e2078cbc61cb` | 28/23 | 14/0 | Checked out | Working document sync, published app knowledge and lease cleanup. Tip is an ancestor of `07f7450`. Preserve both during integration. |
| `stack/oater-transition-atlas-design-b2c1-2` | `79683bf26c92250b456972d53c219222638f23ed` | 28/12 | 5/1 | Checked out and tracked by another worktree | App discovery, installable manifests, Athena graph and CI timeouts. Dashboard assertion commit `5f66e2c` is patch-equivalent on main. |

The builder can submit its own branch for tested integration. It cannot run that workflow on these other threads or delete their remote refs. No merge or deletion was performed. For resumption, re-read live main and the candidate tip before each integration, verify the tested result on main, then recheck the owner and exact tip before any cleanup.
