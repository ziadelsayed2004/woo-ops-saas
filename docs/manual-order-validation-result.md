# Manual order validation result

## Outcome

Completed in the repository. Production use requires deploying the updated main branch.

## Scope delivered

- Missing or invalid fields appear in a focused summary and beside the affected inputs. Correcting
  a field removes its issue; complete fields and calculated totals display a ready confirmation.
- Checks cover contact/address, governorate/rate, selected product, whole-number quantity, minor-unit
  discount/fees, discount versus subtotal, notes/tags limits, tax readiness and transfer proof type/size.
- Optional blank email/notes remain valid. Cleared optional monetary inputs submit zero.
- Phone digits normalize to ASCII, including pasted Arabic/Persian digits. Email/phone inputs use LTR.
- Blank notes no longer cause `MANUAL_ORDER_NOTES_INVALID` in persistence. Clearing notes retains audit history.
- Arabic transfer-proof filenames are URI encoded in an explicitly marked header and decoded before
  writing files. Legacy unencoded headers remain supported; malformed encoded names are rejected.
- API failures explain price, shipping, tax, session or proof problems. After receiving a created order
  ID, retries finish proof/confirmation on that same order and handle an already completed confirmation.
- Inputs are disabled during submission; an immediate submission lock prevents concurrent clicks.
- Semantic headings, native file-picker button and summary scroll spacing support keyboard/mobile use.

## Acceptance evidence

| Criterion                                         | Evidence                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Reproduce and fix a valid order being rejected    | New blank-notes regression failed against the previous build, then passed after the fix                      |
| Identify all missing fields together              | Browser test checks names, phone, address, governorate, product and proof without creating an order          |
| Validate edited values and readiness              | Invalid email/phone/quantity/discount/proof checks, correction and ready-state browser journey               |
| Preserve submitted information on API failure     | Price-change response displays an explanation and retains field values                                       |
| Avoid a duplicate during proof/confirmation retry | Both failure stages complete using one create request                                                        |
| Preserve Unicode filenames                        | Actual HTTP upload/download with Arabic filename, malformed-name rejection and legacy filename compatibility |

## Validation

| Command / suite                                                               | Result                                                       |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `node tools/run-workspaces.mjs build`                                         | Passed                                                       |
| Web strict TypeScript check                                                   | Passed                                                       |
| Web unit tests including validation/locales                                   | 6 passed                                                     |
| Persistence manual-orders/manual-tax tests                                    | 13 passed                                                    |
| API manual-order HTTP journey and manual-import integration                   | 5 passed                                                     |
| Manual-orders browser suite                                                   | 12 passed, including mobile, accessibility and visual checks |
| Formatting, style contract, agent-pack validation, secret scan and diff check | Passed                                                       |

## Files and contracts changed

- `apps/web/src/manualOrderValidation.ts`: pure form checks; English/Arabic messages in locale JSON.
- `apps/web/src/App.tsx` / `App.css`: field feedback, readiness, file picker and completion retry.
- `packages/persistence/src/index.ts`: optional blank-note normalization.
- `apps/api/src/index.ts`: optional `x-file-name-encoding: uri-component` proof-upload header.
- Regression tests and updated manual-form desktop/mobile snapshots.

## Database indexes, migrations, environment or deployment changes

No migration, dependency or environment changes. No live order or WooCommerce record was modified.

## Security, tenancy, money/time and idempotency review

Existing session/CSRF/account authorization and server tax/catalog/money validation remain in force.
Amounts stay as integer minor-unit strings. File paths use generated private IDs and filenames remain
sanitized. Malformed names fail before file writing. Browser validation complements server checks.

## UI/PDF/XLSX evidence

- `test-results/manual-orders-lists-every--fce00-complete-orders-off-the-API-chromium/manual-validation-mobile-ar.png`
- `test-results/manual-orders-marks-correc-b2665-lains-a-server-price-change-chromium/manual-validation-ready-en.png`
- Desktop/mobile baselines under `tests/e2e/manual-orders.spec.ts-snapshots/`.

## Known limitations and follow-up tasks

Completion retry retains the received order ID while this form remains open; it is not a new global
idempotency contract for create requests whose response was never received. Refreshing the form does
not restore its entered values. Saved orders remain in the manual-order workspace. Verification used
local synthetic fixtures, not production customer data.

## Handoff

- Branch: `fix/manual-order-validation`, merged into `main`.
- Reviewer focus: blank optional notes, localized field errors and Unicode proof filenames.
