# Account storage inventory

Browser storage for a signed-in account uses one key shape: `convolve.account.<userId>.<name>`. Callers use `src/session/accountStorage.ts` and pass a logical name. They do not build their own key strings.

A value that must survive a sign-in redirect uses `convolve.handoff.<name>` through `src/session/handoff.ts`. The envelope records the account that may consume it.

These keys live in the current browser only. The account API does not store accent, theme, paper-wallet, or workflow context. Signing in on another device does not restore them. Onboarding progress and the account display name are the server records that do follow the account.

There is no separate theme preference. The workspace is one dark canvas. Accent colour is the appearance preference.

## Account-scoped keys

| Key | Scope | Lifecycle | Migration | Logout |
|---|---|---|---|---|
| `convolve.account.<userId>.accent` | This account, this browser | Written when that account chooses a colour. Signed-out and public pages use Default and do not read this key. | The old `convolve:accent` value has no owner. It is not copied. Each account starts at Default until that account chooses a colour. | Left in place. The next account does not read it. The screen returns to Default before the next account's colour is applied. |
| `convolve.account.<userId>.profile-name` | This account, this browser | Optional local display cache. The server account profile is the name shown on Account. | A previous `convolve_profile_name:<userId>` value is copied once, because that key already names the owner. The unscoped `convolve_profile_name` key is not copied. | Left in place. Unsigned pages use the default label. |
| `convolve.account.<userId>.profile-email` | This account, this browser | Same as the display name. | `convolve_profile_email:<userId>` is copied once. The unscoped key is not. | Left in place. |
| `convolve.account.<userId>.paper-wallet` | This account, this browser | A local figure for comparing deploy capital. It is not the bot ledger and not a broker balance. The server does not store it. | `convolve_paper_wallet_usd:<userId>` is copied once. The unscoped balance is not transferred. | Left in place. Another account receives its own figure or the form's fallback. |
| `convolve.account.<userId>.runs` | This account, this browser | Local running and queued rows, then replaced by that account's server run list. | `convolve_runs:<userId>` is copied once. The unscoped `convolve_runs` list is never loaded. | The in-memory list is cleared and written back to this account's key. It is not merged into the next account. Backend jobs are not cancelled. |
| `convolve.account.<userId>.dismissed-runs` | This account, this tab | Run-notification dismissals. | The unscoped `convolve_dismissed_runs` list is not copied. | Removed for the account that left. |
| `convolve.account.<userId>.hide-research-start` | This account, this browser | Whether the Manage starting screen stays hidden. | `convolve:hide-research-start:<userId>` is copied once. An unscoped flag is not, so the screen is shown again. | Left in place. |
| `convolve.account.<userId>.workflow-context` | This account, this browser | The selected research asset and experiment id. Artifact bodies are not stored. | `convolve:workflow-context:<userId>` is copied once. No unscoped workflow key is read. | The in-memory context is cleared. The stored key for that account remains and is not restored for anyone else. |
| `convolve.account.<userId>.tour-spot` | This account, this tab | The control the tour is pointing at. The tour step itself is stored on the server with the account. | The unscoped `convolve:tour-spot` value is not copied, so the tour resumes from the server step. | Removed for the account that left. |
| `convolve.account.<userId>.beta-offers-seen` | This account, this browser | Whether the planned-offer panel was dismissed. | `convolve:beta-offers-seen:<userId>` is copied once. | Left in place. |

## Authentication handoffs

| Key | Scope | Lifecycle | Migration | Logout or switch |
|---|---|---|---|---|
| `convolve.handoff.referral` | The account that is allowed to claim the invite. Local storage, 14 days. | Written from an invite link before sign-up, with no account yet. The first account that claims it is written onto the envelope. A later account does not receive that code. | An old `convolve.referral` object is not claimed. | Kept when the bound account signs out, so that same account can finish email confirmation. Cleared when the claim succeeds or is refused for good. |
| `convolve.handoff.terms` | The new account created with the checkbox. Session storage, 30 minutes. | Written before Google sign-up. Applied only when that account's creation time is within 30 minutes of the checkbox. An existing account does not consume it. | An old `convolve-pending-terms` value is not applied. | Removed when the bound account signs out, and when acceptance is recorded. An unbound checkbox survives the sign-in redirect. |
| `convolve.handoff.first-model` | The account that starts the beginner model, or the sign-up still in progress. Session storage, 2 hours. | Written from the homepage or a trainer link. Bound when training starts. Another account does not read a bound intent. | Old `convolve.firstModel.intent` and `convolve.firstModel.preview` values are not restored. | A bound intent is removed when that account signs out. An unbound intent survives the sign-in redirect. |
| `convolve.handoff.checkout` | The account that started payment. Session storage, 24 hours. | Written only with that account's id. An unbound checkout is ignored. | An old `convolve.checkout` value is not resumed. | Removed when that account signs out, when payment is cancelled, and when the return is confirmed. |

## Device settings

These are not account data. They stay as they are when the signed-in account changes.

| Key | Where | What it is |
|---|---|---|
| `convolve:sidebar-width` | Local storage | Desktop sidebar width. |
| `convolve:header-height` | Local storage | Desktop header height. |
| `convolve:sidebar-unpinned` | Local storage | Whether the workspace toolbar is unpinned. |
| `convolve.install.dismissed` | Local storage | PWA install prompt dismissed on this browser. |
| `convolve-v2-brand-intro-played` | Session storage | Homepage intro already played in this tab. |
| `sidebar:state` | Cookie written by `src/components/ui/sidebar.tsx` | That component is not mounted by the workspace shell, so the cookie is not part of the signed-in product. |

## Authentication credential

`convolve-auth` and `convolve-auth-code-verifier` are the Supabase session. Preference migration does not remove them. Account deletion removes `convolve.account.<deleted user id>.*`, handoffs bound to that account, `convolve-auth`, and `convolve-auth-code-verifier`, then signs out. Other accounts' keys and device settings stay.

A previous per-user key is copied only when the user id is the final segment after `:`, `.`, or `/`. A shorter id must not match a key that merely contains those characters.

## Left on disk on purpose

Unscoped keys from earlier versions are not deleted and not assigned to whoever signs in next: `convolve:accent`, `convolve_runs`, `convolve_profile_name`, `convolve_profile_email`, `convolve_paper_wallet_usd`, `convolve:hide-research-start`, `convolve_dismissed_runs`, `convolve:tour-spot`, `convolve.referral`, `convolve-pending-terms`, `convolve.checkout`, `convolve.firstModel.intent`, and `convolve.firstModel.preview`.

A previous per-user key is removed only after its value has been copied into `convolve.account.<that same user id>.<name>`.

## What returns to the default

Because the old value has no owner:

- Accent returns to Default for every account until that account chooses a colour.
- An unscoped paper-wallet number is not shown. The form uses its own fallback.
- An unscoped run list is not shown. The server list for the signed-in account is.
- An unscoped research-start dismissal does not hide the screen.
- An unscoped tour position does not move the tour. The server step is used.
- An unscoped profile cache is not shown. The server profile, or the local default label, is used.
