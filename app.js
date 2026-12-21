import {
  ALMSY_DISCLAIMER_FOOTER,
  CRA_OFFICIAL_STATEMENT,
  CRA_NAME_AND_WEBSITE,
  ACKNOWLEDGEMENT_STATEMENT,
  PRIVACY_SESSION_NOTICE,
} from './lib/cra-text.js';
import { createAlmsyDb } from './lib/db.js';
import { formatMoney } from './lib/money.js';
import { findText, findMatches } from './lib/find.js';
import {
  validateOrgProfile,
  formatSerialNumberPreview,
  exportOrgProfileJson,
  importOrgProfileJson,
  SAMPLE_OFFICIAL_CHARITY_PROFILE,
  SAMPLE_ACKNOWLEDGEMENT_CLUB_PROFILE,
  SAMPLE_SIGNATURE_DATA_URL,
} from './lib/org-profile.js';
import { parseCsvText, parseXlsxBuffer } from './lib/parse.js';
import {
  CANONICAL_FIELDS,
  autoGuessMapping,
  buildHeaderSignature,
  applyColumnMapping,
} from './lib/mapping.js';
import { validateRows } from './lib/validate.js';
import { buildAggregationPlan } from './lib/aggregate.js';
import { formatSerial, voidReceipt, exportRegisterCsv } from './lib/numbering.js';
import { buildReceiptModel } from './lib/receipt-model.js';
import { renderSingleReceiptPdf } from './pdf/layout.js';
import { executeGenerationRun, createRunGate } from './lib/generate-run.js';
import { compareRowsWithRegister, splitRowsForRun, normalizeNameForCompare, listSerials } from './lib/issued-check.js';
import {
  buildBackupJson,
  backupFileName,
  parseBackupJson,
  planRestore,
  applyRestore,
  markProfileImported,
  getLastSerialQuestion,
  lastSerialQuestionIsOpen,
  isOtherOrganization,
  parseLastSerialAnswer,
  answerLastSerialQuestion,
  getStorageAnswer,
  askToKeepStorageOnce,
} from './lib/backup.js';
import {
  renderSupportedPlanCard,
  renderSupportedPrompt,
  shouldShowSupportedPrompt,
  dismissSupportedPrompt,
} from './lib/supported-plan.js';

const db = createAlmsyDb();
// One generation run at a time in this window: a second tap on Generate while a run is going does nothing.
const runGate = createRunGate();

const state = {
  step: 'profile',
  orgProfile: null,
  highestSequence: 0,
  profileFeedback: null,
  // Import & Mapping state
  fileName: '',
  rawHeaders: [],
  rawRows: [],
  columnMapping: {},
  savedMappings: {},
  mappedRows: [],
  importFeedback: null,
  sessionSavedAt: null,
  // Validate & Review state
  validationFilter: 'all',
  annualMergeConfirmed: false,
  // Generate & Register state
  isGenerating: false,
  lastRunResult: null,
  lastIssuedSignature: null,
  // Rows that already have a receipt in the register, but that the treasurer confirmed are a
  // different gift (D17 1b). Emptied by a new import and after every run.
  includeAlreadyReceipted: new Set(),
  generateFeedback: null,
  registerEntries: [],
  // Backup and restore (D17 1c). `restore` holds a backup file that was chosen and not yet applied.
  restore: null,
  lastSerialQuestion: null,
  storageAnswer: null,
  // Supported plan: gentle prompt after a batch export (until closed once; remembered in IndexedDB settings)
  supportedPrompt: false,
};

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildRowsSignature(rows, mode, includeIds = []) {
  return (
    String(mode || 'per-gift') +
    '|' +
    (rows || [])
      .map((r) => [r.id, r.fullName, r.date, r.amount, r.forceManualReview ? 'M' : ''].join('~'))
      .join('\n') +
    '|' +
    [...includeIds].sort().join('~')
  );
}

function triggerDownload(bytesOrText, fileName, mimeType) {
  const blob =
    bytesOrText instanceof Uint8Array
      ? new Blob([bytesOrText], { type: mimeType })
      : new Blob([String(bytesOrText)], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function refreshRegisterState() {
  state.orgProfile = await db.getOrgProfile();
  state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
  state.registerEntries = await db.getAllRegisterEntries();
  state.lastSerialQuestion = await getLastSerialQuestion(db);
  state.storageAnswer = await getStorageAnswer(db);
}

function formatDateTimeForScreen(iso) {
  const text = String(iso || '');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) ? `${text.slice(0, 10)} ${text.slice(11, 16)} UTC` : 'date not in the file';
}

function storageAnswerText(answer) {
  if (!answer) return '';
  return answer.granted
    ? "This browser agreed to keep Almsy's data on this device. Keep the backup file all the same."
    : "This browser did not promise to keep Almsy's data: it may clear it if the site is not opened for a while. The backup file is your copy.";
}

async function downloadBackupFile() {
  const profile = await db.getOrgProfile();
  const entries = await db.getAllRegisterEntries();
  const now = new Date();
  triggerDownload(buildBackupJson({ orgProfile: profile, registerEntries: entries, now }), backupFileName(profile, now), 'application/json');
  return entries.length;
}

async function init() {
  const footerDisclaimer = document.getElementById('footer-disclaimer');
  if (footerDisclaimer) footerDisclaimer.textContent = ALMSY_DISCLAIMER_FOOTER;

  const sessionNotice = document.getElementById('footer-session-notice');
  if (sessionNotice) sessionNotice.textContent = PRIVACY_SESSION_NOTICE;

  await refreshRegisterState();
  state.savedMappings = await db.getSavedMappings();

  const savedSession = await db.getSavedDonorSession();
  if (savedSession && Array.isArray(savedSession.mappedRows) && savedSession.mappedRows.length > 0) {
    state.fileName = savedSession.fileName || 'Saved Session';
    state.rawHeaders = savedSession.rawHeaders || [];
    state.rawRows = savedSession.rawRows || [];
    state.columnMapping = savedSession.columnMapping || {};
    state.mappedRows = savedSession.mappedRows;
    state.sessionSavedAt = savedSession.savedAt;
  }

  const nav = document.getElementById('step-nav');
  if (nav) {
    nav.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-step]');
      if (!btn) return;
      state.step = btn.dataset.step;
      if (state.step === 'generate' || state.step === 'profile') {
        await refreshRegisterState();
      }
      render();
    });
  }

  document.getElementById('footer-supported')?.addEventListener('click', async (e) => {
    e.preventDefault();
    await refreshRegisterState();
    showSupportedPlan();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  render();
}

// ---------- find boxes (2026-11-24) ----------
// One box above the donor review table and one above the receipt register. Rows that do not match are only
// hidden: exports and receipt runs always use every row. What was typed survives a redraw of the screen.
const findState = { review: '', register: '' };
function findBox(key, placeholder) {
  return `<div class="find-box"><input type="search" class="find-input" data-find-box="${key}" value="${escapeHtml(
    findState[key]
  )}" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(
    placeholder
  )}" autocomplete="off" spellcheck="false" /><span class="find-count" data-find-count="${key}" role="status" aria-live="polite"></span></div>`;
}
function wireFind(root, key) {
  const box = root.querySelector(`[data-find-box="${key}"]`);
  if (!box) return;
  const rows = [...root.querySelectorAll(`tr[data-find-row="${key}"]`)];
  const count = root.querySelector(`[data-find-count="${key}"]`);
  const apply = () => {
    let shown = 0;
    for (const tr of rows) {
      const ok = findMatches(tr.dataset.find, findState[key]);
      tr.hidden = !ok;
      if (ok) shown += 1;
    }
    count.textContent = findState[key].trim() ? (shown === 0 ? 'No rows match' : `Showing ${shown} of ${rows.length}`) : '';
  };
  box.addEventListener('input', () => {
    findState[key] = box.value;
    apply();
  });
  apply();
}

function render() {
  const tabs = document.querySelectorAll('.step-tab');
  tabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.step === state.step);
  });

  const root = document.getElementById('app-root');
  if (!root) return;

  if (state.step === 'profile') {
    renderProfileScreen(root);
    return;
  }

  if (state.step === 'import') {
    renderImportScreen(root);
    return;
  }

  if (state.step === 'validate') {
    renderValidateScreen(root);
    return;
  }

  if (state.step === 'generate') {
    renderGenerateScreen(root);
    return;
  }
}

/* ============================================================================
 * STEP 1: ORGANIZATION PROFILE SCREEN
 * ========================================================================== */
function renderProfileScreen(root) {
  const p = state.orgProfile;
  const validation = validateOrgProfile(p);
  const isOfficial = p.receiptType === 'official';
  const serialPreview = formatSerialNumberPreview(p);
  const minSeq = Math.max(1, state.highestSequence + 1);

  root.innerHTML = `
    <div class="grid-2">
      <div>
        <div class="card">
          <div class="card-header">
            <div>
              <h2>1. Organization Profile &amp; Receipt Mode</h2>
              <p class="card-subtitle">Configure your organization's letterhead, numbering, and CRA compliance mode.</p>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn" id="btn-load-sample-charity">Load Sample Charity</button>
              <button type="button" class="btn" id="btn-load-sample-club">Load Sample Club</button>
            </div>
          </div>

          ${
            state.profileFeedback
              ? `<div class="callout ${
                  state.profileFeedback.type === 'error' ? 'callout-warn' : 'callout-success'
                }" id="profile-feedback">${escapeHtml(state.profileFeedback.message)}</div>`
              : ''
          }

          <div class="field">
            <label>Receipt Mode (Choose carefully)</label>
            <div class="mode-selector">
              <button type="button" class="mode-card ${isOfficial ? 'active' : ''}" data-receipt-type="official">
                <div class="mode-card-title">
                  <span>Official Donation Receipt</span>
                  ${isOfficial ? '<span class="badge badge-blue">Selected</span>' : ''}
                </div>
                <div class="mode-card-desc">
                  For registered Canadian charities with a valid CRA registration number (<code>123456789RR0001</code>). Includes all mandatory CRA tax fields.
                </div>
              </button>
              <button type="button" class="mode-card ${!isOfficial ? 'active' : ''}" data-receipt-type="acknowledgement">
                <div class="mode-card-title">
                  <span>Thank-You Acknowledgement</span>
                  ${!isOfficial ? '<span class="badge badge-valid">Selected</span>' : ''}
                </div>
                <div class="mode-card-desc">
                  For clubs, unregistered temples, and community groups. Clearly states it is <strong>not</strong> a tax receipt for income tax purposes.
                </div>
              </button>
            </div>
          </div>

          ${
            !isOfficial
              ? `<div class="callout callout-warn">
                  <strong>Non-Registered Organization Mode:</strong> Non-registered groups cannot issue income tax receipts. Almsy will omit any CRA registration number and print an explicit non-tax acknowledgement statement on every PDF.
                </div>`
              : ''
          }

          <div class="field">
            <label for="inp-legalName">Organization Legal Name ${isOfficial ? '(as on file with CRA)' : ''}</label>
            <input type="text" id="inp-legalName" value="${escapeHtml(p.legalName)}" placeholder="e.g. Sri Ganesha Cultural & Charitable Foundation" />
          </div>

          <div class="field">
            <label for="inp-address">Organization Mailing Address ${isOfficial ? '(as on file with CRA)' : ''}</label>
            <input type="text" id="inp-address" value="${escapeHtml(p.address)}" placeholder="e.g. 2400 Markham Rd, Scarborough, ON M1B 2W6" />
          </div>

          ${
            isOfficial
              ? `<div class="field">
                  <label for="inp-regNumber">
                    CRA Charity Registration Number
                    ${
                      validation.fieldErrors.registrationNumber
                        ? `<span class="badge badge-error">${escapeHtml(validation.fieldErrors.registrationNumber)}</span>`
                        : `<span class="badge badge-valid">Valid 9 digits + RR + 4 digits</span>`
                    }
                  </label>
                  <input type="text" id="inp-regNumber" value="${escapeHtml(p.registrationNumber)}" placeholder="e.g. 842910374RR0001" maxlength="15" />
                  <span class="hint">Format strictly validated against <code>^\\d{9}RR\\d{4}$</code></span>
                </div>`
              : ''
          }

          <div class="grid-2">
            <div class="field">
              <label for="inp-placeOfIssue">Place / Locality of Issue</label>
              <input type="text" id="inp-placeOfIssue" value="${escapeHtml(p.placeOfIssue)}" placeholder="e.g. Toronto, ON" />
            </div>
            <div class="field">
              <label for="inp-taxYear">Tax Year</label>
              <input type="number" id="inp-taxYear" value="${escapeHtml(p.taxYear)}" min="2000" max="2100" />
            </div>
          </div>

          <div class="grid-3">
            <div class="field">
              <label for="inp-prefix">Receipt Serial Prefix</label>
              <input type="text" id="inp-prefix" value="${escapeHtml(p.receiptPrefix)}" placeholder="e.g. SGT-2026-" />
            </div>
            <div class="field">
              <label for="inp-nextSequence">Next Sequence # (Min: ${minSeq})</label>
              <input type="number" id="inp-nextSequence" value="${escapeHtml(p.nextSequence)}" min="${minSeq}" />
              <span class="hint">Preview: <strong>${escapeHtml(serialPreview)}</strong></span>
            </div>
            <div class="field">
              <label for="sel-aggregation">Receipt Grouping Mode</label>
              <select id="sel-aggregation">
                <option value="per-gift" ${p.aggregationMode === 'per-gift' ? 'selected' : ''}>One receipt per gift</option>
                <option value="annual" ${p.aggregationMode === 'annual' ? 'selected' : ''}>Annual consolidated (per donor)</option>
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="inp-signerName">Authorized Signer Full Name</label>
              <input type="text" id="inp-signerName" value="${escapeHtml(p.authorizedSignerName)}" placeholder="e.g. Ramesh Subramanian" />
            </div>
            <div class="field">
              <label for="inp-signerTitle">Authorized Signer Title</label>
              <input type="text" id="inp-signerTitle" value="${escapeHtml(p.authorizedSignerTitle)}" placeholder="e.g. Honorary Treasurer" />
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label>Authorized Signature Image (PNG)</label>
              <div class="upload-box">
                ${
                  p.signatureDataUrl
                    ? `<img src="${escapeHtml(p.signatureDataUrl)}" alt="Authorized signature preview" class="upload-preview" />`
                    : `<span class="hint">No signature PNG uploaded yet</span>`
                }
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <label class="btn" style="cursor:pointer;">
                    Upload PNG
                    <input type="file" id="file-signature" accept="image/png,image/jpeg" style="display:none;" />
                  </label>
                  <button type="button" class="btn" id="btn-sample-sig">Use Sample</button>
                  ${
                    p.signatureDataUrl
                      ? `<button type="button" class="btn btn-danger" id="btn-clear-sig">Clear</button>`
                      : ''
                  }
                </div>
              </div>
            </div>

            <div class="field">
              <label>Organization Logo (PNG/JPG)</label>
              <div class="upload-box">
                ${
                  p.logoDataUrl
                    ? `<img src="${escapeHtml(p.logoDataUrl)}" alt="Organization logo preview" class="upload-preview" />`
                    : `<span class="hint">Optional letterhead logo</span>`
                }
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <label class="btn" style="cursor:pointer;">
                    Upload Logo
                    <input type="file" id="file-logo" accept="image/png,image/jpeg" style="display:none;" />
                  </label>
                  ${
                    p.logoDataUrl
                      ? `<button type="button" class="btn btn-danger" id="btn-clear-logo">Clear</button>`
                      : ''
                  }
                </div>
              </div>
            </div>
          </div>

          <div class="field" style="margin-top:6px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
              <input type="checkbox" id="chk-duplicate-stub" ${p.includeDuplicateStub ? 'checked' : ''} />
              Include detachable "Organization File Copy" stub on the bottom of each Letter PDF page
            </label>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-top:18px; padding-top:16px; border-top:1px solid var(--line);">
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn" id="btn-export-profile">Export Profile JSON</button>
              <label class="btn" style="cursor:pointer;">
                Import Profile JSON
                <input type="file" id="file-import-profile" accept="application/json,.json" style="display:none;" />
              </label>
            </div>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" id="btn-save-profile">Save Profile &amp; Continue →</button>
            </div>
          </div>
        </div>
      </div>

      <div>
        <div class="card">
          <div class="card-header">
            <div>
              <h3>Live Letterhead &amp; Receipt Preview</h3>
              <p class="card-subtitle">Preview of how each Letter PDF receipt will look with your current profile.</p>
            </div>
            <span class="badge ${validation.ok ? 'badge-valid' : 'badge-warn'}">
              ${validation.ok ? '✓ Profile Ready' : `${validation.errors.length} field(s) needed`}
            </span>
          </div>

          <div class="receipt-preview-paper ${isOfficial ? 'official-mode' : 'ack-mode'}" id="live-receipt-preview">
            <div class="rp-header">
              <div class="rp-org-block">
                ${
                  p.logoDataUrl
                    ? `<img src="${escapeHtml(p.logoDataUrl)}" alt="Logo" class="rp-logo" />`
                    : ''
                }
                <div>
                  <div class="rp-org-name">${escapeHtml(p.legalName || 'Your Organization Legal Name')}</div>
                  <div class="rp-org-meta">${escapeHtml(p.address || 'Organization Mailing Address')}</div>
                  ${
                    isOfficial
                      ? `<div class="rp-org-meta"><strong>CRA Registration No.:</strong> ${escapeHtml(
                          p.registrationNumber || '123456789RR0001'
                        )}</div>`
                      : ''
                  }
                </div>
              </div>
              <div style="text-align:right;">
                <div class="rp-label">Receipt Serial No.</div>
                <div class="rp-val" style="font-family:var(--font-mono); font-size:14px;">${escapeHtml(serialPreview)}</div>
              </div>
            </div>

            <div class="rp-statement-banner">
              ${escapeHtml(isOfficial ? CRA_OFFICIAL_STATEMENT : ACKNOWLEDGEMENT_STATEMENT)}
            </div>

            <div class="rp-grid">
              <div class="rp-box">
                <div class="rp-label">Donor Full Name &amp; Address</div>
                <div class="rp-val">Priya K. Sharma</div>
                <div class="rp-org-meta">120 Bloor St E, Toronto, ON M4W 1B7</div>
              </div>
              <div class="rp-box">
                <div class="rp-label">${isOfficial ? 'Eligible Amount of Gift (CAD)' : 'Contribution Amount (CAD)'}</div>
                <div class="rp-amount-val">${formatMoney(25000)}</div>
                <div class="rp-org-meta">Payment Method: e-Transfer</div>
              </div>
            </div>

            <div class="rp-grid">
              <div class="rp-box">
                <div class="rp-label">${
                  p.aggregationMode === 'annual' ? 'Calendar Year of Gifts' : 'Date Gift Received'
                }</div>
                <div class="rp-val">${
                  p.aggregationMode === 'annual'
                    ? `${escapeHtml(p.taxYear)} (Annual Consolidated)`
                    : `${escapeHtml(p.taxYear)}-04-15`
                }</div>
              </div>
              <div class="rp-box">
                <div class="rp-label">Date &amp; Place Receipt Issued</div>
                <div class="rp-val">${new Date().toISOString().slice(0, 10)} · ${escapeHtml(
                  p.placeOfIssue || 'City, Province'
                )}</div>
              </div>
            </div>

            <div class="rp-footer-row">
              <div>
                ${
                  isOfficial
                    ? `<div class="rp-label">Tax Regulator Reference</div>
                       <div class="rp-val" style="font-size:12px;">${escapeHtml(CRA_NAME_AND_WEBSITE)}</div>`
                    : `<div class="rp-label">Non-Tax Notice</div>
                       <div class="rp-val" style="font-size:12px; color:var(--amber);">Not a tax receipt for income tax purposes.</div>`
                }
              </div>
              <div style="text-align:right;">
                ${
                  p.signatureDataUrl
                    ? `<img src="${escapeHtml(p.signatureDataUrl)}" alt="Authorized Signature" class="rp-sig-img" />`
                    : ''
                }
                <div class="rp-sig-line">
                  <strong>${escapeHtml(p.authorizedSignerName || 'Authorized Signer')}</strong>
                  ${p.authorizedSignerTitle ? ` · ${escapeHtml(p.authorizedSignerTitle)}` : ''}
                </div>
              </div>
            </div>

            <div class="rp-disclaimer">
              ${escapeHtml(ALMSY_DISCLAIMER_FOOTER)}
            </div>
          </div>
        </div>
        ${renderSupportedPlanCard()}
      </div>
    </div>
  `;

  wireProfileEvents(root);
}

function readProfileInputsFromDom(root) {
  const p = { ...state.orgProfile };
  const val = (id) => {
    const el = root.querySelector(`#${id}`);
    return el ? el.value : undefined;
  };
  if (val('inp-legalName') !== undefined) p.legalName = val('inp-legalName');
  if (val('inp-address') !== undefined) p.address = val('inp-address');
  if (val('inp-regNumber') !== undefined) p.registrationNumber = val('inp-regNumber');
  if (val('inp-placeOfIssue') !== undefined) p.placeOfIssue = val('inp-placeOfIssue');
  if (val('inp-taxYear') !== undefined) p.taxYear = Number(val('inp-taxYear')) || p.taxYear;
  if (val('inp-prefix') !== undefined) p.receiptPrefix = val('inp-prefix');
  if (val('inp-nextSequence') !== undefined) p.nextSequence = Number(val('inp-nextSequence')) || 1;
  if (val('sel-aggregation') !== undefined) p.aggregationMode = val('sel-aggregation');
  if (val('inp-signerName') !== undefined) p.authorizedSignerName = val('inp-signerName');
  if (val('inp-signerTitle') !== undefined) p.authorizedSignerTitle = val('inp-signerTitle');
  const dupChk = root.querySelector('#chk-duplicate-stub');
  if (dupChk) p.includeDuplicateStub = dupChk.checked;
  return p;
}

function wireProfileEvents(root) {
  root.querySelectorAll('[data-receipt-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.orgProfile = readProfileInputsFromDom(root);
      state.orgProfile.receiptType = btn.dataset.receiptType;
      if (state.orgProfile.receiptType === 'acknowledgement') {
        state.orgProfile.registrationNumber = '';
      }
      state.profileFeedback = null;
      renderProfileScreen(root);
    });
  });

  const inputIds = [
    'inp-legalName',
    'inp-address',
    'inp-regNumber',
    'inp-placeOfIssue',
    'inp-taxYear',
    'inp-prefix',
    'inp-nextSequence',
    'sel-aggregation',
    'inp-signerName',
    'inp-signerTitle',
    'chk-duplicate-stub',
  ];
  inputIds.forEach((id) => {
    const el = root.querySelector(`#${id}`);
    if (!el) return;
    el.addEventListener('change', async () => {
      state.orgProfile = readProfileInputsFromDom(root);
      state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
      renderProfileScreen(root);
    });
  });

  const btnCharity = root.querySelector('#btn-load-sample-charity');
  if (btnCharity) {
    btnCharity.addEventListener('click', async () => {
      state.orgProfile = await db.saveOrgProfile({ ...SAMPLE_OFFICIAL_CHARITY_PROFILE });
      state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
      state.profileFeedback = {
        type: 'success',
        message: 'Loaded sample Registered Charity profile (Official Donation Receipt mode).',
      };
      renderProfileScreen(root);
    });
  }

  const btnClub = root.querySelector('#btn-load-sample-club');
  if (btnClub) {
    btnClub.addEventListener('click', async () => {
      state.orgProfile = await db.saveOrgProfile({ ...SAMPLE_ACKNOWLEDGEMENT_CLUB_PROFILE });
      state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
      state.profileFeedback = {
        type: 'success',
        message: 'Loaded sample Community Club profile (Non-Tax Thank-You Acknowledgement mode).',
      };
      renderProfileScreen(root);
    });
  }

  const fileSig = root.querySelector('#file-signature');
  if (fileSig) {
    fileSig.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.orgProfile = readProfileInputsFromDom(root);
        state.orgProfile.signatureDataUrl = String(reader.result || '');
        renderProfileScreen(root);
      };
      reader.readAsDataURL(file);
    });
  }

  const btnSampleSig = root.querySelector('#btn-sample-sig');
  if (btnSampleSig) {
    btnSampleSig.addEventListener('click', () => {
      state.orgProfile = readProfileInputsFromDom(root);
      state.orgProfile.signatureDataUrl = SAMPLE_SIGNATURE_DATA_URL;
      renderProfileScreen(root);
    });
  }

  const btnClearSig = root.querySelector('#btn-clear-sig');
  if (btnClearSig) {
    btnClearSig.addEventListener('click', () => {
      state.orgProfile = readProfileInputsFromDom(root);
      state.orgProfile.signatureDataUrl = '';
      renderProfileScreen(root);
    });
  }

  const fileLogo = root.querySelector('#file-logo');
  if (fileLogo) {
    fileLogo.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.orgProfile = readProfileInputsFromDom(root);
        state.orgProfile.logoDataUrl = String(reader.result || '');
        renderProfileScreen(root);
      };
      reader.readAsDataURL(file);
    });
  }

  const btnClearLogo = root.querySelector('#btn-clear-logo');
  if (btnClearLogo) {
    btnClearLogo.addEventListener('click', () => {
      state.orgProfile = readProfileInputsFromDom(root);
      state.orgProfile.logoDataUrl = '';
      renderProfileScreen(root);
    });
  }

  const btnExport = root.querySelector('#btn-export-profile');
  if (btnExport) {
    btnExport.addEventListener('click', () => {
      state.orgProfile = readProfileInputsFromDom(root);
      const jsonStr = exportOrgProfileJson(state.orgProfile);
      triggerDownload(
        jsonStr,
        `almsy-org-profile-${state.orgProfile.taxYear || 2026}.json`,
        'application/json'
      );
    });
  }

  const fileImport = root.querySelector('#file-import-profile');
  if (fileImport) {
    fileImport.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const imported = importOrgProfileJson(String(reader.result || ''));
          state.orgProfile = await db.saveOrgProfile(imported);
          state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
          // No register on this computer: before the first run Almsy asks for the last serial
          // number that was used, so the numbering does not start again (D17 1c).
          const question = await markProfileImported(db);
          state.lastSerialQuestion = await getLastSerialQuestion(db);
          state.profileFeedback = {
            type: 'success',
            message: question
              ? 'Organization profile imported and saved locally. This computer has no receipt register yet: before the first run, Step 4 asks for the last receipt number your organization used.'
              : 'Organization profile imported and saved locally.',
          };
        } catch (err) {
          state.profileFeedback = {
            type: 'error',
            message: `Import failed: ${err.message}`,
          };
        }
        renderProfileScreen(root);
      };
      reader.readAsText(file);
    });
  }

  const btnSave = root.querySelector('#btn-save-profile');
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      state.orgProfile = readProfileInputsFromDom(root);
      const check = validateOrgProfile(state.orgProfile);
      if (!check.ok) {
        state.profileFeedback = {
          type: 'error',
          message: `Please fix before continuing: ${check.errors.join(' · ')}`,
        };
        renderProfileScreen(root);
        return;
      }
      state.orgProfile = await db.saveOrgProfile(check.normalized);
      state.highestSequence = await db.getHighestSequence(state.orgProfile.receiptPrefix);
      state.profileFeedback = {
        type: 'success',
        message: 'Organization profile saved to local IndexedDB.',
      };
      state.step = 'import';
      render();
    });
  }
}

/* ============================================================================
 * STEP 2: IMPORT SPREADSHEET & MAP COLUMNS
 * ========================================================================== */
function renderImportScreen(root) {
  const hasFile = state.rawHeaders.length > 0 && state.rawRows.length > 0;
  const savedMappingNames = Object.keys(state.savedMappings || {});

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>2. Import Donation Spreadsheet &amp; Map Columns</h2>
          <p class="card-subtitle">
            Upload a <code>.csv</code> or <code>.xlsx</code> spreadsheet. Everything is parsed in your browser memory — donor data never leaves your device.
          </p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn" id="btn-load-sample-140">Load sample-140.csv (140 rows)</button>
          <button type="button" class="btn" id="btn-load-messy">Load messy.csv (Error QA)</button>
          <button type="button" class="btn" id="btn-load-sample-xlsx">Load sample.xlsx (25 rows)</button>
        </div>
      </div>

      ${
        state.importFeedback
          ? `<div class="callout ${
              state.importFeedback.type === 'error' ? 'callout-warn' : 'callout-success'
            }">${escapeHtml(state.importFeedback.message)}</div>`
          : ''
      }

      <label class="dropzone" style="display:block;">
        <div class="dropzone-title">
          ${
            hasFile
              ? `📄 Loaded: ${escapeHtml(state.fileName)} (${state.rawRows.length} rows, ${state.rawHeaders.length} columns)`
              : 'Click to select a Donation Spreadsheet (.csv or .xlsx)'
          }
        </div>
        <div class="card-subtitle">
          Supports Excel (.xlsx) and CSV exports from Interac e-Transfer, bank ledgers, or Google Sheets.
        </div>
        <input type="file" id="file-spreadsheet" accept=".csv,.xlsx,.xls,text/csv" style="display:none;" />
      </label>

      <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-top:14px;">
        <div class="hint">
          🔒 <strong>Session Privacy:</strong> ${escapeHtml(PRIVACY_SESSION_NOTICE)}
          ${
            state.sessionSavedAt
              ? ` <span class="badge badge-valid">Session saved (${escapeHtml(state.sessionSavedAt.slice(0, 19))})</span>`
              : ''
          }
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${
            hasFile
              ? `<button type="button" class="btn" id="btn-save-session">Save this session</button>`
              : ''
          }
          ${
            state.sessionSavedAt
              ? `<button type="button" class="btn btn-danger" id="btn-clear-session">Clear saved session</button>`
              : ''
          }
        </div>
      </div>
    </div>

    ${
      hasFile
        ? `<div class="card">
            <div class="card-header">
              <div>
                <h3>Column Mapping (${state.rawHeaders.length} columns detected)</h3>
                <p class="card-subtitle">
                  Almsy auto-guessed your columns below. Adjust any dropdown if needed, or save this mapping for future runs.
                </p>
              </div>
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                ${
                  savedMappingNames.length > 0
                    ? `<select id="sel-saved-mapping" style="padding:7px 10px; border-radius:6px; border:1px solid var(--line);">
                        <option value="">Load saved mapping…</option>
                        ${savedMappingNames
                          .map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
                          .join('')}
                       </select>`
                    : ''
                }
                <button type="button" class="btn" id="btn-auto-guess">Re-run Auto-Guess</button>
                <button type="button" class="btn" id="btn-save-mapping">Save Mapping Preset</button>
              </div>
            </div>

            <div class="mapping-grid">
              ${CANONICAL_FIELDS.map((field) => {
                const selectedCol = state.columnMapping[field.key] || '';
                const sampleVal =
                  selectedCol && state.rawRows[0] ? state.rawRows[0][selectedCol] || '' : '';
                const isMapped = Boolean(selectedCol);
                return `
                  <div class="mapping-card ${isMapped ? 'mapped' : field.required ? 'missing-req' : ''}">
                    <div class="field" style="margin-bottom:0;">
                      <label for="map-${escapeHtml(field.key)}">
                        ${escapeHtml(field.label)}
                        ${field.required ? '<span class="badge badge-warn">Required</span>' : ''}
                      </label>
                      <select id="map-${escapeHtml(field.key)}" data-map-field="${escapeHtml(field.key)}">
                        <option value="">— Not mapped —</option>
                        ${state.rawHeaders
                          .map(
                            (h) =>
                              `<option value="${escapeHtml(h)}" ${
                                selectedCol === h ? 'selected' : ''
                              }>${escapeHtml(h)}</option>`
                          )
                          .join('')}
                      </select>
                      <span class="hint">
                        ${
                          isMapped
                            ? `Row 1 sample: <strong>${escapeHtml(sampleVal || '(empty)')}</strong>`
                            : 'Select column if present'
                        }
                      </span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            <div style="margin-top:20px;">
              <h4>Preview of Mapped Donor Rows (First 5 of ${state.mappedRows.length})</h4>
              <div class="table-scroll" style="margin-top:8px;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Donor Full Name</th>
                      <th>Street Address</th>
                      <th>City / Prov</th>
                      <th>Postal Code</th>
                      <th>Gift Date</th>
                      <th>Amount</th>
                      <th>Method</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${state.mappedRows
                      .slice(0, 5)
                      .map(
                        (r) => `
                          <tr>
                            <td>${r.rowIndex}</td>
                            <td><strong>${escapeHtml(r.fullName || '—')}</strong></td>
                            <td>${escapeHtml(r.addressLine1 || '—')}</td>
                            <td>${escapeHtml([r.city, r.province].filter(Boolean).join(', ') || '—')}</td>
                            <td><code>${escapeHtml(r.postalCode || '—')}</code></td>
                            <td>${escapeHtml(r.date || '—')}</td>
                            <td><strong>${escapeHtml(r.amount || '—')}</strong></td>
                            <td>${escapeHtml(r.method || '—')}</td>
                          </tr>
                        `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:18px; padding-top:16px; border-top:1px solid var(--line);">
              <button type="button" class="btn" id="btn-back-profile">← Back to Profile</button>
              <button type="button" class="btn btn-primary" id="btn-proceed-validate">
                Validate ${state.mappedRows.length} Rows →
              </button>
            </div>
          </div>`
        : ''
    }
  `;

  wireImportEvents(root);
}

async function ingestParsedSheet(fileName, headers, rows) {
  state.fileName = fileName;
  state.rawHeaders = headers;
  state.rawRows = rows;

  const sig = buildHeaderSignature(headers);
  if (state.savedMappings && state.savedMappings[sig]) {
    state.columnMapping = { ...state.savedMappings[sig] };
  } else {
    state.columnMapping = autoGuessMapping(headers);
  }
  state.mappedRows = applyColumnMapping(state.rawRows, state.columnMapping);
  findState.review = '';
  state.annualMergeConfirmed = false;
  state.lastRunResult = null;
  state.includeAlreadyReceipted = new Set();
  state.importFeedback = {
    type: 'success',
    message: `Loaded "${fileName}" (${rows.length} donor rows) and auto-mapped columns.`,
  };
}

function wireImportEvents(root) {
  const fileInput = root.querySelector('#file-spreadsheet');
  if (fileInput) {
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        if (/\.xlsx?$/i.test(file.name)) {
          const buf = await file.arrayBuffer();
          const parsed = parseXlsxBuffer(buf);
          await ingestParsedSheet(file.name, parsed.headers, parsed.rows);
        } else {
          const text = await file.text();
          const parsed = parseCsvText(text);
          await ingestParsedSheet(file.name, parsed.headers, parsed.rows);
        }
      } catch (err) {
        state.importFeedback = {
          type: 'error',
          message: `Failed to parse file: ${err.message}`,
        };
      }
      renderImportScreen(root);
    });
  }

  const loadFixture = async (url, label, isXlsx = false) => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (isXlsx) {
        const buf = await res.arrayBuffer();
        const parsed = parseXlsxBuffer(buf);
        await ingestParsedSheet(label, parsed.headers, parsed.rows);
      } else {
        const text = await res.text();
        const parsed = parseCsvText(text);
        await ingestParsedSheet(label, parsed.headers, parsed.rows);
      }
    } catch (err) {
      state.importFeedback = {
        type: 'error',
        message: `Could not load fixture ${label}: ${err.message}`,
      };
    }
    renderImportScreen(root);
  };

  root.querySelector('#btn-load-sample-140')?.addEventListener('click', () =>
    loadFixture('./fixtures/sample-140.csv', 'sample-140.csv', false)
  );
  root.querySelector('#btn-load-messy')?.addEventListener('click', () =>
    loadFixture('./fixtures/messy.csv', 'messy.csv', false)
  );
  root.querySelector('#btn-load-sample-xlsx')?.addEventListener('click', () =>
    loadFixture('./fixtures/sample.xlsx', 'sample.xlsx', true)
  );

  root.querySelectorAll('[data-map-field]').forEach((sel) => {
    sel.addEventListener('change', () => {
      state.columnMapping[sel.dataset.mapField] = sel.value;
      state.mappedRows = applyColumnMapping(state.rawRows, state.columnMapping);
      renderImportScreen(root);
    });
  });

  root.querySelector('#btn-auto-guess')?.addEventListener('click', () => {
    state.columnMapping = autoGuessMapping(state.rawHeaders);
    state.mappedRows = applyColumnMapping(state.rawRows, state.columnMapping);
    renderImportScreen(root);
  });

  root.querySelector('#btn-save-mapping')?.addEventListener('click', async () => {
    const presetName = state.fileName ? `Mapping (${state.fileName})` : 'Default Mapping';
    const sig = buildHeaderSignature(state.rawHeaders);
    await db.saveColumnMapping(presetName, state.columnMapping);
    await db.saveColumnMapping(sig, state.columnMapping);
    state.savedMappings = await db.getSavedMappings();
    state.importFeedback = {
      type: 'success',
      message: `Saved column mapping preset "${presetName}".`,
    };
    renderImportScreen(root);
  });

  root.querySelector('#sel-saved-mapping')?.addEventListener('change', (e) => {
    const key = e.target.value;
    if (!key || !state.savedMappings[key]) return;
    state.columnMapping = { ...state.savedMappings[key] };
    state.mappedRows = applyColumnMapping(state.rawRows, state.columnMapping);
    renderImportScreen(root);
  });

  root.querySelector('#btn-save-session')?.addEventListener('click', async () => {
    await db.saveDonorSession({
      fileName: state.fileName,
      rawHeaders: state.rawHeaders,
      rawRows: state.rawRows,
      columnMapping: state.columnMapping,
      mappedRows: state.mappedRows,
    });
    const saved = await db.getSavedDonorSession();
    state.sessionSavedAt = saved?.savedAt || new Date().toISOString();
    state.importFeedback = {
      type: 'success',
      message: 'Donor session saved to local storage on this device.',
    };
    renderImportScreen(root);
  });

  root.querySelector('#btn-clear-session')?.addEventListener('click', async () => {
    await db.clearSavedDonorSession();
    state.sessionSavedAt = null;
    state.importFeedback = {
      type: 'success',
      message: 'Cleared saved session from local IndexedDB (rows remain in memory until tab closes).',
    };
    renderImportScreen(root);
  });

  root.querySelector('#btn-back-profile')?.addEventListener('click', () => {
    state.step = 'profile';
    render();
  });

  root.querySelector('#btn-proceed-validate')?.addEventListener('click', () => {
    state.step = 'validate';
    render();
  });
}

/* ============================================================================
 * STEP 3: VALIDATE & REVIEW SCREEN
 * ========================================================================== */
function renderValidateScreen(root) {
  if (!state.mappedRows || state.mappedRows.length === 0) {
    root.innerHTML = `
      <div class="card">
        <h2>3. Validate &amp; Review</h2>
        <p class="card-subtitle">No donor spreadsheet loaded yet.</p>
        <div style="margin-top:14px;">
          <button type="button" class="btn btn-primary" id="btn-goto-import">← Go to Step 2: Import Spreadsheet</button>
        </div>
      </div>
    `;
    root.querySelector('#btn-goto-import')?.addEventListener('click', () => {
      state.step = 'import';
      render();
    });
    return;
  }

  const taxYear = state.orgProfile?.taxYear || 2026;
  const valResult = validateRows(state.mappedRows, { taxYear });
  const { counts, rows, validRows, errorRows, manualReviewRows } = valResult;

  const aggPlan = buildAggregationPlan(validRows, {
    mode: state.orgProfile?.aggregationMode || 'per-gift',
    taxYear,
  });

  let filteredRows = rows;
  if (state.validationFilter === 'error') filteredRows = errorRows;
  else if (state.validationFilter === 'valid') filteredRows = validRows;
  else if (state.validationFilter === 'manual_review') filteredRows = manualReviewRows;

  const canProceed =
    counts.errors === 0 &&
    counts.valid > 0 &&
    (!aggPlan.requiresMergeConfirmation || state.annualMergeConfirmed);

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>3. Validate &amp; Review Donor Records (Tax Year ${escapeHtml(taxYear)})</h2>
          <p class="card-subtitle">
            Every row is checked against CRA &amp; Canadian address rules. Fix errors inline below; out-of-scope gifts are routed to the "Needs Manual Review" bucket.
          </p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn" id="btn-revalidate">Re-Validate All</button>
          ${
            counts.manualReview > 0
              ? `<button type="button" class="btn" id="btn-export-manual-csv">Download Manual Review CSV (${counts.manualReview})</button>`
              : ''
          }
        </div>
      </div>

      <div class="kpi-strip">
        <div class="kpi-box">
          <div class="kpi-num">${counts.total}</div>
          <div class="kpi-lbl">Total Imported Rows</div>
        </div>
        <div class="kpi-box" style="border-left:4px solid var(--green);">
          <div class="kpi-num" style="color:var(--green);">${counts.valid}</div>
          <div class="kpi-lbl">Valid &amp; Ready (${formatMoney(aggPlan.totalAmountCents)})</div>
        </div>
        <div class="kpi-box" style="border-left:4px solid var(--red);">
          <div class="kpi-num" style="color:var(--red);">${counts.errors}</div>
          <div class="kpi-lbl">Blocking Errors (Fix Inline)</div>
        </div>
        <div class="kpi-box" style="border-left:4px solid var(--amber);">
          <div class="kpi-num" style="color:var(--amber);">${counts.manualReview}</div>
          <div class="kpi-lbl">Needs Manual Review (Excluded)</div>
        </div>
      </div>

      ${
        counts.errors > 0
          ? `<div class="callout callout-warn">
              <strong>Generation Blocked (${counts.errors} error row${counts.errors === 1 ? '' : 's'}):</strong>
              Fix the highlighted red fields inline below, or move complex rows to the "Needs Manual Review" bucket before generating receipts.
            </div>`
          : `<div class="callout callout-success">
              <strong>All ${counts.valid} eligible rows pass validation!</strong>
              ${
                counts.manualReview > 0
                  ? `(${counts.manualReview} out-of-scope row(s) are safely isolated in the "Needs Manual Review" bucket and will not produce receipts.)`
                  : ''
              }
            </div>`
      }

      <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin:16px 0 12px;">
        <div class="filter-pills">
          <button type="button" class="filter-pill ${state.validationFilter === 'all' ? 'active' : ''}" data-vfilter="all">
            All Rows (${counts.total})
          </button>
          <button type="button" class="filter-pill ${state.validationFilter === 'error' ? 'active' : ''}" data-vfilter="error">
            Errors Only (${counts.errors})
          </button>
          <button type="button" class="filter-pill ${state.validationFilter === 'valid' ? 'active' : ''}" data-vfilter="valid">
            Valid (${counts.valid})
          </button>
          <button type="button" class="filter-pill ${state.validationFilter === 'manual_review' ? 'active' : ''}" data-vfilter="manual_review">
            Needs Manual Review (${counts.manualReview})
          </button>
        </div>
        ${findBox('review', 'Find a donor: name, address, postal code, amount')}
      </div>

      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Status / Issues</th>
              <th>Donor Full Name</th>
              <th>Street Address</th>
              <th>City</th>
              <th>Prov</th>
              <th>Postal Code</th>
              <th>Gift Date</th>
              <th>Amount (CAD)</th>
              <th>Method</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filteredRows
              .map((r) => {
                const fe = r.fieldErrors || {};
                const trClass =
                  r.status === 'error'
                    ? 'row-error-tr'
                    : r.status === 'manual_review'
                    ? 'row-manual-tr'
                    : '';
                return `
                  <tr class="${trClass}" data-row-id="${escapeHtml(r.id)}" data-find-row="review" data-find="${escapeHtml(
                    findText([r.fullName, r.addressLine1, r.city, r.province, r.postalCode, r.dateRaw || r.date, r.amountRaw || r.amount, r.method])
                  )}">
                    <td>${r.rowIndex}</td>
                    <td style="min-width:190px;">
                      ${
                        r.status === 'valid'
                          ? `<span class="badge badge-valid">✓ Valid</span>`
                          : r.status === 'manual_review'
                          ? `<span class="badge badge-warn">Needs Manual Review</span>
                             <ul class="err-list" style="color:var(--amber);">
                               ${r.manualReviewReasons.map((m) => `<li>• ${escapeHtml(m)}</li>`).join('')}
                             </ul>`
                          : `<span class="badge badge-error">✕ ${r.errors.length} Error(s)</span>
                             <ul class="err-list">
                               ${r.errors.map((e) => `<li>• ${escapeHtml(e)}</li>`).join('')}
                             </ul>`
                      }
                    </td>
                    <td>
                      <input type="text" class="inline-input ${fe.fullName ? 'has-err' : ''}"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="fullName"
                        value="${escapeHtml(r.fullName)}" placeholder="First Last" />
                    </td>
                    <td>
                      <input type="text" class="inline-input ${fe.addressLine1 ? 'has-err' : ''}"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="addressLine1"
                        value="${escapeHtml(r.addressLine1)}" placeholder="123 Main St" />
                    </td>
                    <td>
                      <input type="text" class="inline-input" style="min-width:85px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="city"
                        value="${escapeHtml(r.city)}" placeholder="City" />
                    </td>
                    <td>
                      <input type="text" class="inline-input" style="min-width:52px; max-width:64px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="province"
                        value="${escapeHtml(r.province)}" placeholder="ON" />
                    </td>
                    <td>
                      <input type="text" class="inline-input ${fe.postalCode ? 'has-err' : ''}" style="min-width:82px; max-width:98px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="postalCode"
                        value="${escapeHtml(r.postalCode)}" placeholder="M5V 2T6" />
                    </td>
                    <td>
                      <input type="text" class="inline-input ${fe.date ? 'has-err' : ''}" style="min-width:98px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="date"
                        value="${escapeHtml(r.dateRaw || r.date)}" placeholder="YYYY-MM-DD" />
                    </td>
                    <td>
                      <input type="text" class="inline-input ${fe.amount ? 'has-err' : ''}" style="min-width:86px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="amount"
                        value="${escapeHtml(r.amountRaw || r.amount)}" placeholder="$100.00" />
                    </td>
                    <td>
                      <input type="text" class="inline-input" style="min-width:90px;"
                        data-edit-id="${escapeHtml(r.id)}" data-edit-field="method"
                        value="${escapeHtml(r.method)}" placeholder="e-Transfer" />
                    </td>
                    <td style="white-space:nowrap;">
                      ${
                        r.isDuplicate && !r.duplicateConfirmed
                          ? `<button type="button" class="btn" style="padding:4px 8px; min-height:30px; font-size:11.5px;" data-confirm-dup="${escapeHtml(
                              r.id
                            )}">Confirm Distinct</button> `
                          : ''
                      }
                      ${
                        r.status !== 'manual_review'
                          ? `<button type="button" class="btn" style="padding:4px 8px; min-height:30px; font-size:11.5px;" data-move-manual="${escapeHtml(
                              r.id
                            )}">→ Manual Review</button> `
                          : `<button type="button" class="btn" style="padding:4px 8px; min-height:30px; font-size:11.5px;" data-restore-manual="${escapeHtml(
                              r.id
                            )}">Restore as Cash</button> `
                      }
                      <button type="button" class="btn btn-danger" style="padding:4px 8px; min-height:30px; font-size:11.5px;" data-delete-row="${escapeHtml(
                        r.id
                      )}">Remove</button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${
      aggPlan.mode === 'annual' && aggPlan.mergeGroups.length > 0
        ? `<div class="card">
            <div class="card-header">
              <div>
                <h3>Annual Consolidated Mode — Donor Merge Confirmation (${aggPlan.mergeGroups.length} donors with multiple gifts)</h3>
                <p class="card-subtitle">
                  Matched by normalized donor full name + Canadian postal code. Review and confirm the merged annual totals below before generating receipts.
                </p>
              </div>
              <span class="badge badge-blue">${validRows.length} gifts → ${aggPlan.receiptItems.length} annual receipts</span>
            </div>

            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Donor Full Name</th>
                    <th>Postal Code &amp; Address</th>
                    <th>Gifts Merged</th>
                    <th>Individual Gifts</th>
                    <th>Consolidated Annual Total</th>
                  </tr>
                </thead>
                <tbody>
                  ${aggPlan.mergeGroups
                    .map(
                      (mg) => `
                        <tr>
                          <td><strong>${escapeHtml(mg.donorFullName)}</strong></td>
                          <td><code>${escapeHtml(mg.postalCode)}</code> · ${escapeHtml(mg.donorAddress)}</td>
                          <td><span class="badge badge-blue">${mg.giftCount} gifts</span></td>
                          <td>
                            ${mg.gifts
                              .map((g) => `${escapeHtml(g.isoDate)}: <strong>${escapeHtml(g.amountFormatted)}</strong>`)
                              .join(' + ')}
                          </td>
                          <td><strong style="color:var(--blue-d); font-size:14px;">${escapeHtml(mg.amountFormatted)}</strong></td>
                        </tr>
                      `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <div style="margin-top:14px;">
              <label style="display:flex; align-items:center; gap:8px; font-weight:600; cursor:pointer;">
                <input type="checkbox" id="chk-confirm-annual-merge" ${state.annualMergeConfirmed ? 'checked' : ''} />
                I confirm that the ${aggPlan.mergeGroups.length} donor merge group(s) above represent the same individual donors for tax year ${escapeHtml(taxYear)}.
              </label>
            </div>
          </div>`
        : ''
    }

    <div class="card" style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
      <button type="button" class="btn" id="btn-back-import">← Back to Column Mapping</button>
      <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
        <span class="hint">
          ${
            canProceed
              ? `Ready to generate <strong>${aggPlan.receiptItems.length}</strong> ${
                  state.orgProfile?.receiptType === 'official' ? 'Official Tax Receipts' : 'Thank-You Acknowledgements'
                }.`
              : counts.errors > 0
              ? `Fix ${counts.errors} blocking error row(s) to enable generation.`
              : aggPlan.requiresMergeConfirmation && !state.annualMergeConfirmed
              ? `Confirm the Annual Donor Merge checkbox above to enable generation.`
              : 'No valid rows available.'
          }
        </span>
        <button type="button" class="btn btn-primary" id="btn-proceed-generate" ${canProceed ? '' : 'disabled'}>
          Proceed to Generate (${aggPlan.receiptItems.length} Receipts) →
        </button>
      </div>
    </div>
  `;

  wireValidateEvents(root, manualReviewRows);
}

function wireValidateEvents(root, manualReviewRows) {
  wireFind(root, 'review');
  root.querySelectorAll('[data-vfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.validationFilter = btn.dataset.vfilter;
      renderValidateScreen(root);
    });
  });

  root.querySelectorAll('[data-edit-id]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const rowId = inp.dataset.editId;
      const field = inp.dataset.editField;
      const target = state.mappedRows.find((r) => r.id === rowId);
      if (!target) return;
      target[field] = inp.value.trim();
      if (field === 'fullName') {
        target.firstName = '';
        target.middleInitial = '';
        target.lastName = '';
      }
      renderValidateScreen(root);
    });
  });

  root.querySelector('#btn-revalidate')?.addEventListener('click', () => {
    renderValidateScreen(root);
  });

  root.querySelectorAll('[data-confirm-dup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rowId = btn.dataset.confirmDup;
      const target = state.mappedRows.find((r) => r.id === rowId);
      if (target) {
        target.duplicateConfirmed = true;
      }
      renderValidateScreen(root);
    });
  });

  root.querySelectorAll('[data-move-manual]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rowId = btn.dataset.moveManual;
      const target = state.mappedRows.find((r) => r.id === rowId);
      if (target) target.forceManualReview = true;
      renderValidateScreen(root);
    });
  });

  root.querySelectorAll('[data-restore-manual]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rowId = btn.dataset.restoreManual;
      const target = state.mappedRows.find((r) => r.id === rowId);
      if (target) {
        target.forceManualReview = false;
        target.method = 'Cash';
        target.advantage = '';
        target.notes = '';
        target.isReplacement = false;
      }
      renderValidateScreen(root);
    });
  });

  root.querySelectorAll('[data-delete-row]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rowId = btn.dataset.deleteRow;
      state.mappedRows = state.mappedRows.filter((r) => r.id !== rowId);
      renderValidateScreen(root);
    });
  });

  root.querySelector('#btn-export-manual-csv')?.addEventListener('click', () => {
    const headers = ['Row', 'Donor Full Name', 'Address', 'Postal Code', 'Date', 'Amount', 'Method', 'Manual Review Reasons'];
    const lines = [
      headers.join(','),
      ...manualReviewRows.map((r) =>
        [
          r.rowIndex,
          `"${String(r.fullName || '').replace(/"/g, '""')}"`,
          `"${String(r.addressLine1 || '').replace(/"/g, '""')}"`,
          `"${String(r.postalCode || '').replace(/"/g, '""')}"`,
          `"${String(r.dateRaw || r.date || '').replace(/"/g, '""')}"`,
          `"${String(r.amountRaw || r.amount || '').replace(/"/g, '""')}"`,
          `"${String(r.method || '').replace(/"/g, '""')}"`,
          `"${String((r.manualReviewReasons || []).join('; ')).replace(/"/g, '""')}"`,
        ].join(',')
      ),
    ];
    triggerDownload(
      lines.join('\n') + '\n',
      `almsy-manual-review-${state.orgProfile?.taxYear || 2026}.csv`,
      'text/csv;charset=utf-8'
    );
  });

  root.querySelector('#chk-confirm-annual-merge')?.addEventListener('change', (e) => {
    state.annualMergeConfirmed = e.target.checked;
    renderValidateScreen(root);
  });

  root.querySelector('#btn-back-import')?.addEventListener('click', () => {
    state.step = 'import';
    render();
  });

  root.querySelector('#btn-proceed-generate')?.addEventListener('click', async () => {
    await refreshRegisterState();
    state.step = 'generate';
    render();
  });
}

/* ============================================================================
 * STEP 4: GENERATE RUN (ZIP + COMBINED PDF + REGISTER CSV) & VOID ACTION
 * ========================================================================== */
function renderGenerateScreen(root) {
  const p = state.orgProfile;
  const profileCheck = validateOrgProfile(p);
  const taxYear = p?.taxYear || 2026;
  const valResult = validateRows(state.mappedRows || [], { taxYear });

  // Compare the gifts with the register (D17 1b): a gift that already has an ISSUED receipt is left
  // out of the run, unless the treasurer confirmed for that row that it is a different gift.
  const issuedCheck = compareRowsWithRegister(valResult.validRows, state.registerEntries || []);
  for (const id of [...state.includeAlreadyReceipted]) {
    if (!issuedCheck.flaggedRowIds.has(id)) state.includeAlreadyReceipted.delete(id);
  }
  const split = splitRowsForRun(valResult.validRows, issuedCheck, state.includeAlreadyReceipted);
  // Gifts that this window receipted a moment ago are on the "run complete" card, not in the list.
  const lastRunSerials = new Set((state.lastRunResult?.assignedReceipts || []).map((r) => r.serialNumber));
  const flaggedToShow = issuedCheck.flagged.filter((f) => !f.serials.some((sn) => lastRunSerials.has(sn)));

  const aggPlan = buildAggregationPlan(split.rowsToIssue, {
    mode: p?.aggregationMode || 'per-gift',
    taxYear,
  });

  const needsMergeConfirm = aggPlan.requiresMergeConfirmation && !state.annualMergeConfirmed;
  // Guard against issuing the same gifts twice: the exact row set that produced the last run
  // cannot be generated again until the rows change or a new file is imported.
  const rowsSignature = buildRowsSignature(state.mappedRows, p?.aggregationMode, state.includeAlreadyReceipted);
  const alreadyIssued =
    Boolean(state.lastRunResult) && state.lastIssuedSignature === rowsSignature;
  // The profile came from a file and there is no register here: ask for the last number used first.
  const lastSerialOpen = lastSerialQuestionIsOpen(state.lastSerialQuestion, state.registerEntries || [], p.receiptPrefix);
  const canGenerate =
    profileCheck.ok &&
    valResult.counts.errors === 0 &&
    aggPlan.receiptItems.length > 0 &&
    !needsMergeConfirm &&
    !alreadyIssued &&
    !lastSerialOpen &&
    !state.isGenerating;

  const startSeq = Math.max(Number(p.nextSequence) || 1, state.highestSequence + 1);
  const firstSerialPreview = formatSerial(p.receiptPrefix || 'ALM-2026-', startSeq, p.sequencePadding || 5);
  const lastSerialPreview =
    aggPlan.receiptItems.length > 0
      ? formatSerial(
          p.receiptPrefix || 'ALM-2026-',
          startSeq + aggPlan.receiptItems.length - 1,
          p.sequencePadding || 5
        )
      : firstSerialPreview;

  const sortedRegister = [...(state.registerEntries || [])].sort(
    (a, b) => (b.sequenceNumber || 0) - (a.sequenceNumber || 0)
  );

  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>4. Generate Numbered Receipts &amp; Permanent Register</h2>
          <p class="card-subtitle">
            Generates Letter PDFs on your letterhead, increments your sequential receipt counter in IndexedDB, and packages a single ZIP + combined file-copy PDF + register CSV.
          </p>
        </div>
        <span class="badge ${p.receiptType === 'official' ? 'badge-blue' : 'badge-valid'}">
          ${p.receiptType === 'official' ? 'Official Tax Receipt Mode' : 'Thank-You Acknowledgement Mode'}
        </span>
      </div>

      ${
        state.generateFeedback
          ? `<div class="callout ${
              state.generateFeedback.type === 'error' ? 'callout-warn' : 'callout-success'
            }">${escapeHtml(state.generateFeedback.message)}</div>`
          : ''
      }

      ${
        !profileCheck.ok
          ? `<div class="callout callout-warn">
              <strong>Organization Profile Incomplete:</strong> ${escapeHtml(profileCheck.errors.join(' · '))}
              <div style="margin-top:8px;">
                <button type="button" class="btn" id="btn-fix-profile">← Complete Organization Profile</button>
              </div>
            </div>`
          : ''
      }
      ${
        valResult.counts.errors > 0
          ? `<div class="callout callout-warn">
              <strong>${valResult.counts.errors} row(s) still have validation errors.</strong> Go back to Step 3 and fix them before generating.
            </div>`
          : ''
      }
      ${
        needsMergeConfirm
          ? `<div class="callout callout-warn">
              <strong>Annual mode:</strong> ${aggPlan.mergeGroups.length} donor merge group(s) must be confirmed in Step 3 before generating.
            </div>`
          : ''
      }
      ${
        alreadyIssued
          ? `<div class="callout callout-success">
              <strong>These ${state.lastRunResult.receiptCount} receipts were already issued</strong> in run ${escapeHtml(
                state.lastRunResult.runId
              )}. Download them below. To issue more receipts, import a new spreadsheet in Step 2; to re-print one, use the PDF button in the register.
            </div>`
          : ''
      }

      ${renderAlreadyReceiptedCallout({ issuedCheck, flaggedToShow, split, aggPlan, taxYear })}
      ${
        lastSerialOpen
          ? `<div class="callout callout-warn" id="last-serial-question">
              ${
                state.lastSerialQuestion.afterRestore
                  ? `<strong>Were receipts issued after this backup was saved?</strong>
              The backup was saved on ${escapeHtml(formatDateTimeForScreen(state.lastSerialQuestion.backupSavedAt))}. Almsy cannot see receipts that were issued later. If there are any with the prefix <code>${escapeHtml(
                p.receiptPrefix
              )}</code>, type the number of the last one, and numbering continues after it. A number that donors already hold is then never given out again.`
                  : `<strong>Has your organization issued receipts before?</strong>
              This profile came from a file and this computer has no receipts with the prefix <code>${escapeHtml(
                p.receiptPrefix
              )}</code>, so Almsy cannot see which numbers were already used. If receipts with this prefix were issued before, type the number of the last one, and numbering continues after it. A number that donors already hold is then never given out again.`
              }
              <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-top:10px;">
                <input type="text" id="inp-last-serial" inputmode="numeric" autocomplete="off" placeholder="e.g. 140 or ${escapeHtml(
                  formatSerial(p.receiptPrefix || 'ALM-2026-', 140, p.sequencePadding || 5)
                )}" style="max-width:260px;" />
                <button type="button" class="btn btn-primary" id="btn-last-serial-save">Continue after this number</button>
                <button type="button" class="btn" id="btn-last-serial-none">${
                  state.lastSerialQuestion.afterRestore ? 'None were issued after the backup' : 'No receipts were issued before'
                }</button>
              </div>
              ${
                state.lastSerialQuestion.afterRestore
                  ? ''
                  : '<div class="hint" style="margin-top:8px;">If you have a backup file from Almsy, use "Restore from a backup file" below instead: it brings the register back.</div>'
              }
            </div>`
          : ''
      }

      <div class="kpi-strip">
        <div class="kpi-box">
          <div class="kpi-num">${aggPlan.receiptItems.length}</div>
          <div class="kpi-lbl">Receipts Ready to Issue (${escapeHtml(aggPlan.mode)})</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-num" style="color:var(--blue-d);">${formatMoney(aggPlan.totalAmountCents)}</div>
          <div class="kpi-lbl">Total Eligible Amount (CAD)</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-num" style="font-size:18px; font-family:var(--font-mono);">
            ${escapeHtml(firstSerialPreview)} → ${escapeHtml(lastSerialPreview)}
          </div>
          <div class="kpi-lbl">Next Serial Range (Never Reused)</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-num">${sortedRegister.length}</div>
          <div class="kpi-lbl">Total Receipts in Local Register</div>
        </div>
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; margin-top:16px;">
        <button type="button" class="btn" id="btn-back-validate">← Back to Validate &amp; Review</button>
        <button type="button" class="btn btn-primary" id="btn-run-generate" ${canGenerate ? '' : 'disabled'}>
          ${
            state.isGenerating
              ? 'Generating PDFs & Packaging ZIP…'
              : `Generate ${aggPlan.receiptItems.length} Numbered PDFs + ZIP + Register`
          }
        </button>
      </div>
    </div>

    ${
      state.lastRunResult
        ? `<div class="card" style="border-left:5px solid var(--green);" id="run-complete-card">
            <div class="card-header">
              <div>
                <h3>✓ Generation Run Complete (${escapeHtml(state.lastRunResult.runId)})</h3>
                <p class="card-subtitle">
                  Generated <strong>${state.lastRunResult.receiptCount}</strong> numbered PDFs + combined file copy + register in <strong>${(
                    state.lastRunResult.elapsedMs / 1000
                  ).toFixed(2)} s</strong> on-device. Next sequence number is now <strong>${
                    state.lastRunResult.nextSequenceAfter
                  }</strong>.
                </p>
              </div>
              <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <button type="button" class="btn btn-success" id="btn-dl-zip">
                  ⬇ Download All Receipts (.zip)
                </button>
                <button type="button" class="btn btn-primary" id="btn-dl-combined-pdf">
                  ⬇ Download All as One Combined PDF (File Copy)
                </button>
                <button type="button" class="btn" id="btn-dl-run-csv">
                  ⬇ Download Register (.csv)
                </button>
              </div>
            </div>
            <div class="callout" id="backup-offer" style="margin-top:12px;">
              <strong>Now save a backup file.</strong> The receipt register lives only in this browser. The backup file holds your profile and the whole register, and it is what brings them back if this browser's storage is cleared or you move to another computer. Keep it outside this browser, for example on a USB stick or your organization's shared drive.
              <div style="margin-top:8px;">
                <button type="button" class="btn btn-success" id="btn-dl-backup-after-run">⬇ Download backup file</button>
              </div>
              <div class="hint" style="margin-top:8px;" id="storage-answer">${escapeHtml(storageAnswerText(state.storageAnswer))}</div>
            </div>
            ${state.supportedPrompt ? renderSupportedPrompt() : ''}
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-header">
        <div>
          <h3>Permanent Receipt Register (${sortedRegister.length} record${sortedRegister.length === 1 ? '' : 's'})</h3>
          <p class="card-subtitle">
            Stored in local IndexedDB. Serial numbers are never reused or decremented. Marking a receipt <strong>VOID</strong> keeps it in the register for your CRA audit trail.
          </p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          ${sortedRegister.length > 0 ? findBox('register', 'Find a receipt: serial, donor, amount, year') : ''}
          ${
            sortedRegister.length > 0
              ? `<button type="button" class="btn" id="btn-export-full-register">⬇ Download Register CSV (${sortedRegister.length})</button>`
              : ''
          }
          <button type="button" class="btn" id="btn-dl-backup">⬇ Download backup file</button>
          <label class="btn" style="cursor:pointer;">
            Restore from a backup file
            <input type="file" id="file-restore-backup" accept="application/json,.json" style="display:none;" />
          </label>
        </div>
      </div>

      ${renderRestorePanel()}

      ${
        sortedRegister.length === 0
          ? `<div class="callout">No receipts have been generated yet. Run a batch above to populate your register.</div>`
          : `<div class="table-scroll">
              <table class="data-table" id="register-table">
                <thead>
                  <tr>
                    <th>Serial Number</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Donor Full Name</th>
                    <th>Donor Address</th>
                    <th>Amount (CAD)</th>
                    <th>Gift Date / Year</th>
                    <th>Issued</th>
                    <th>Run ID</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${sortedRegister
                    .map(
                      (entry) => `
                        <tr data-serial="${escapeHtml(entry.serialNumber)}" data-find-row="register" data-find="${escapeHtml(
                          findText([entry.serialNumber, entry.receiptType, entry.status === 'VOID' ? 'VOID' : 'ISSUED', entry.donorName, entry.donorAddress,
                            entry.amountFormatted || formatMoney(entry.amountCents), entry.giftDateOrYear, entry.issueDate, entry.runId, entry.voidReason])
                        )}">
                          <td><code style="font-weight:700;">${escapeHtml(entry.serialNumber)}</code></td>
                          <td>
                            <span class="badge ${entry.receiptType === 'official' ? 'badge-blue' : 'badge-valid'}">
                              ${escapeHtml(entry.receiptType)}
                            </span>
                          </td>
                          <td>
                            ${
                              entry.status === 'VOID'
                                ? `<span class="badge badge-error" title="${escapeHtml(entry.voidReason || '')}">VOID</span>`
                                : `<span class="badge badge-valid">ISSUED</span>`
                            }
                          </td>
                          <td><strong>${escapeHtml(entry.donorName)}</strong></td>
                          <td>${escapeHtml(entry.donorAddress)}</td>
                          <td><strong>${escapeHtml(entry.amountFormatted || formatMoney(entry.amountCents))}</strong></td>
                          <td>${escapeHtml(entry.giftDateOrYear)}</td>
                          <td>${escapeHtml(entry.issueDate)}</td>
                          <td><small>${escapeHtml(entry.runId)}</small></td>
                          <td style="white-space:nowrap;">
                            <button type="button" class="btn" style="padding:4px 8px; min-height:30px; font-size:11.5px;"
                              data-dl-single="${escapeHtml(entry.serialNumber)}">
                              PDF
                            </button>
                            ${
                              entry.status !== 'VOID'
                                ? `<button type="button" class="btn btn-danger" style="padding:4px 8px; min-height:30px; font-size:11.5px;"
                                    data-void-serial="${escapeHtml(entry.serialNumber)}">
                                    Void
                                  </button>`
                                : `<small style="color:var(--red); margin-left:6px;">${escapeHtml(
                                    entry.voidReason || 'Voided'
                                  )}</small>`
                            }
                          </td>
                        </tr>
                      `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;

  wireGenerateEvents(root, { issuedCheck, split });
}

/**
 * The question before a restore (D17 1c): what is on this computer, what is in the file, and what
 * the restore will do. Nothing is changed until "Restore" is pressed.
 */
function renderRestorePanel() {
  const r = state.restore;
  if (!r) return '';
  if (r.error) {
    return `<div class="callout callout-warn" id="restore-panel">
      <strong>${escapeHtml(r.fileName)} was not restored.</strong> ${escapeHtml(r.error)}
      <div style="margin-top:8px;"><button type="button" class="btn" id="btn-restore-cancel">Close</button></div>
    </div>`;
  }
  const plan = planRestore({
    currentProfile: state.orgProfile,
    currentEntries: state.registerEntries || [],
    backup: r.backup,
    replaceProfile: r.replaceProfile,
  });
  const side = (label, sum, extra = '') => `
    <div class="rp-box">
      <div class="rp-label">${label}</div>
      <div class="rp-val">${sum.receiptCount} receipt${sum.receiptCount === 1 ? '' : 's'}${
        sum.receiptCount > 0 ? ` (${escapeHtml(sum.firstSerial)} to ${escapeHtml(sum.lastSerial)})` : ''
      }</div>
      <div class="rp-org-meta">${sum.voidCount > 0 ? `${sum.voidCount} of them VOID · ` : ''}Next number: ${escapeHtml(sum.nextSequence)}</div>
      <div class="rp-org-meta">Organization: ${escapeHtml(sum.organization || 'none yet')}${
        sum.prefix ? ` · prefix ${escapeHtml(sum.prefix)}` : ''
      }</div>
      ${extra}
    </div>`;

  let profileLine = '';
  if (!plan.fileHasProfile) {
    profileLine = 'The file holds no organization profile. The profile on this computer stays as it is.';
  } else if (plan.profileBlankHere) {
    profileLine = `This computer has no organization profile yet, so the one in the file (${escapeHtml(plan.inFile.organization)}) will be used.`;
  } else {
    profileLine = `<label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="chk-restore-profile" ${r.replaceProfile ? 'checked' : ''} />
        Also replace the organization profile on this computer (${escapeHtml(plan.onThisComputer.organization)}) with the one in the file (${escapeHtml(
          plan.inFile.organization
        )})
      </label>
      <span class="hint">Not ticked: the profile on this computer stays as it is.</span>`;
  }

  return `
    <div class="callout ${plan.ok ? '' : 'callout-warn'}" id="restore-panel">
      <strong>Restore from ${escapeHtml(r.fileName)}?</strong> Nothing has been changed yet.
      <div class="rp-grid" style="margin-top:10px;">
        ${side('On this computer now', plan.onThisComputer)}
        ${side('In the backup file', plan.inFile, `<div class="rp-org-meta">Saved: ${escapeHtml(formatDateTimeForScreen(plan.inFile.exportedAt))}</div>`)}
      </div>
      ${
        plan.ok
          ? `<div style="margin-top:10px;">
              <strong>A restore will add ${plan.toAdd.length} receipt${plan.toAdd.length === 1 ? '' : 's'}</strong> that ${
                plan.toAdd.length === 1 ? 'is' : 'are'
              } not on this computer.
              ${plan.alreadyHere > 0 ? `${plan.alreadyHere} receipt${plan.alreadyHere === 1 ? ' is' : 's are'} already here and stay${plan.alreadyHere === 1 ? 's' : ''} exactly as ${plan.alreadyHere === 1 ? 'it is' : 'they are'}.` : ''}
              No receipt on this computer is removed or changed. The next receipt number will be <strong>${plan.nextSequenceAfter}</strong>, never lower than it is now.
              ${
                plan.statusDiffers.length > 0
                  ? `<div class="hint" style="margin-top:6px;">ISSUED on one side and VOID on the other, left as ${plan.statusDiffers.length === 1 ? 'it is' : 'they are'} on this computer: ${escapeHtml(
                      listSerials(plan.statusDiffers)
                    )}.</div>`
                  : ''
              }
              ${
                plan.otherOrganization
                  ? `<div style="margin-top:8px;" id="restore-other-org"><strong>This backup belongs to another organization</strong> (${escapeHtml(
                      plan.inFile.organization
                    )}; this computer is set up for ${escapeHtml(
                      plan.onThisComputer.organization
                    )}). Its receipts cannot be taken out of this register again.</div>`
                  : ''
              }
              <div style="margin-top:8px;">${profileLine}</div>
              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
                <button type="button" class="btn btn-primary" id="btn-restore-apply" ${plan.changesSomething ? '' : 'disabled'}>
                  ${plan.changesSomething ? `Restore ${plan.toAdd.length} receipt${plan.toAdd.length === 1 ? '' : 's'}` : 'Nothing to restore: it is all here already'}
                </button>
                <button type="button" class="btn" id="btn-restore-cancel">Cancel</button>
              </div>
            </div>`
          : `<div style="margin-top:10px;">
              <strong>This file cannot be restored here.</strong> ${plan.conflicts.length} serial number${
                plan.conflicts.length === 1 ? '' : 's'
              } already exist${plan.conflicts.length === 1 ? 's' : ''} on this computer with different details (another donor, amount or date): <code>${escapeHtml(
                listSerials(plan.conflicts.map((c) => c.serialNumber), 8)
              )}</code>. Almsy never changes a receipt that is in the register, so nothing will be restored. If the receipts on this computer were only a try-out, open Almsy in a browser profile that has no receipts yet and restore the file there.
              <div style="margin-top:10px;"><button type="button" class="btn" id="btn-restore-cancel">Close</button></div>
            </div>`
      }
    </div>`;
}

/**
 * The list of gifts that already have a receipt in the register (D17 1b). They are left out of the
 * run. The treasurer can tick a gift and, after a second question, include it: two real gifts can
 * have the same donor, date and amount.
 */
function renderAlreadyReceiptedCallout({ issuedCheck, flaggedToShow, split, aggPlan, taxYear }) {
  const notes = [];
  if (issuedCheck.yearOnlySerials.length > 0) {
    notes.push(
      `${escapeHtml(listSerials(issuedCheck.yearOnlySerials))}: one receipt for a whole year whose list of gifts was not saved. Single gifts could not be compared with it, so every gift of that donor in that year is treated as already receipted.`
    );
  }
  if (issuedCheck.notComparedSerials.length > 0) {
    notes.push(
      `Could not be compared, because the register has no donor name, gift date or amount for them: ${escapeHtml(
        listSerials(issuedCheck.notComparedSerials)
      )}. Check these receipts by hand.`
    );
  }
  if (flaggedToShow.length === 0) {
    return notes.length > 0
      ? `<div class="callout" id="already-receipted-notes">${notes.map((n) => `<div>${n}</div>`).join('')}</div>`
      : '';
  }

  const included = flaggedToShow.filter((f) => state.includeAlreadyReceipted.has(f.rowId));
  const leftOutCount = flaggedToShow.length - included.length;

  // Annual mode: a donor who already has a receipt gets a new one for the new gifts only.
  let annualLines = '';
  if (aggPlan.mode === 'annual') {
    const leftOutByDonor = new Map();
    for (const f of split.leftOut) {
      const key = normalizeNameForCompare(f.donorFullName);
      if (!leftOutByDonor.has(key)) leftOutByDonor.set(key, []);
      leftOutByDonor.get(key).push(...f.serials);
    }
    const lines = aggPlan.receiptItems
      .filter((item) => leftOutByDonor.has(normalizeNameForCompare(item.donorFullName)))
      .map(
        (item) =>
          `<li><strong>${escapeHtml(item.donorFullName)}</strong> already has ${escapeHtml(
            listSerials(leftOutByDonor.get(normalizeNameForCompare(item.donorFullName)))
          )}. The new receipt covers only ${item.giftCount} gift${item.giftCount === 1 ? '' : 's'} not yet receipted: ${escapeHtml(
            formatMoney(item.amountCents)
          )}.</li>`
      );
    if (lines.length > 0) {
      annualLines = `<div style="margin-top:10px;"><strong>New gifts of donors who already have a receipt for ${escapeHtml(
        taxYear
      )}:</strong><ul style="margin:6px 0 0 18px;">${lines.join('')}</ul></div>`;
    }
  }

  return `
    <div class="callout callout-warn" id="already-receipted">
      <strong>${flaggedToShow.length} gift${flaggedToShow.length === 1 ? '' : 's'} in this file already ${
        flaggedToShow.length === 1 ? 'has' : 'have'
      } a receipt in the register.</strong>
      ${
        leftOutCount > 0
          ? `${leftOutCount} ${leftOutCount === 1 ? 'is' : 'are'} left out of this run, so no donor gets a second receipt for the same gift.`
          : ''
      }
      ${
        included.length > 0
          ? `<strong>${included.length} will get a second receipt</strong> because you confirmed ${
              included.length === 1 ? 'it is a different gift' : 'they are different gifts'
            }.`
          : ''
      }
      A receipt marked VOID does not count.
      <div class="table-scroll" style="margin-top:10px;">
        <table class="data-table" id="already-receipted-table">
          <thead>
            <tr><th>Row</th><th>Donor</th><th>Gift date</th><th>Amount</th><th>Receipt already issued</th><th>Different gift?</th></tr>
          </thead>
          <tbody>
            ${flaggedToShow
              .map((f) => {
                const isIncluded = state.includeAlreadyReceipted.has(f.rowId);
                return `<tr>
                  <td>${escapeHtml(f.rowIndex)}</td>
                  <td><strong>${escapeHtml(f.donorFullName)}</strong></td>
                  <td>${escapeHtml(f.isoDate)}</td>
                  <td>${escapeHtml(formatMoney(f.amountCents))}</td>
                  <td><code>${escapeHtml(listSerials(f.serials))}</code>${
                    f.how === 'year' ? ' <small>(year receipt, single gifts not compared)</small>' : ''
                  }</td>
                  <td>${
                    isIncluded
                      ? '<span class="badge badge-warn">Will get a second receipt</span>'
                      : `<label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-include-row="${escapeHtml(
                          f.rowId
                        )}" /> Include</label>`
                  }</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
        ${
          leftOutCount > 0
            ? '<button type="button" class="btn" id="btn-include-ticked">Include the ticked gifts…</button>'
            : ''
        }
        ${
          included.length > 0
            ? '<button type="button" class="btn" id="btn-leave-out-all">Leave them all out again</button>'
            : ''
        }
      </div>
      <div class="hint" style="margin-top:8px;">
        Two real gifts can have the same donor, date and amount. Only then tick the gift and include it. To replace a wrong receipt, mark the old one VOID in the register below first.
      </div>
      ${annualLines}
      ${notes.map((n) => `<div class="hint" style="margin-top:8px;">${n}</div>`).join('')}
    </div>`;
}

function wireGenerateEvents(root, { issuedCheck, split }) {
  root.querySelector('#btn-fix-profile')?.addEventListener('click', () => {
    state.step = 'profile';
    render();
  });

  root.querySelector('#btn-back-validate')?.addEventListener('click', () => {
    state.step = 'validate';
    render();
  });

  root.querySelector('#btn-run-generate')?.addEventListener('click', async () => {
    if (state.isGenerating || runGate.busy) return;
    const outcome = await runGate.run(async () => {
      try {
        state.isGenerating = true;
        state.generateFeedback = null;
        renderGenerateScreen(root);

        // The run builds every file first and writes the register last. It only comes back with
        // files when the register was written, so a download is never offered for unsaved receipts.
        // What this screen showed goes with the run: the run stops if the register says otherwise now.
        const includeIds = [...state.includeAlreadyReceipted];
        const runResult = await executeGenerationRun({
          db,
          rows: state.mappedRows,
          alreadyReceipted: {
            leaveOut: split.leftOut.map((f) => f.rowId),
            include: includeIds,
          },
        });

        state.lastRunResult = runResult;
        state.lastIssuedSignature = buildRowsSignature(state.mappedRows, state.orgProfile?.aggregationMode, []);
        state.includeAlreadyReceipted = new Set();
        state.isGenerating = false;
        await refreshRegisterState();
        state.generateFeedback = {
          type: 'success',
          message: `Generated ${runResult.receiptCount} receipts (${runResult.assignedReceipts[0].serialNumber} to ${
            runResult.assignedReceipts[runResult.assignedReceipts.length - 1].serialNumber
          }) in ${(runResult.elapsedMs / 1000).toFixed(2)}s.`,
        };
      } catch (err) {
        state.isGenerating = false;
        state.generateFeedback = {
          type: 'error',
          // A run error (err.code) is already a whole sentence that says what was and was not saved.
          message: err && err.code ? err.message : `Generation failed: ${err.message}`,
        };
        // Show the register and the next numbers as they are now (another window may have issued receipts).
        await refreshRegisterState().catch(() => {});
      }
    });
    if (!outcome.started) return;
    renderGenerateScreen(root);
    // After the first real run, ask the browser once to keep this site's storage (D17 1c). The files are
    // on the screen by now: a browser may show a prompt that stays open, and nothing may wait for it.
    if (state.generateFeedback?.type === 'success' && !state.storageAnswer) {
      askToKeepStorageOnce({
        db,
        storage: typeof navigator !== 'undefined' ? navigator.storage : undefined,
        profile: state.orgProfile,
      })
        .then((answer) => {
          if (!answer) return;
          state.storageAnswer = answer;
          const line = root.querySelector('#storage-answer');
          if (line) line.textContent = storageAnswerText(answer);
        })
        .catch(() => {});
    }
  });

  root.querySelector('#btn-include-ticked')?.addEventListener('click', () => {
    const ticked = [...root.querySelectorAll('[data-include-row]')]
      .filter((box) => box.checked)
      .map((box) => box.dataset.includeRow);
    const chosen = issuedCheck.flagged.filter((f) => ticked.includes(f.rowId));
    if (chosen.length === 0) {
      state.generateFeedback = {
        type: 'error',
        message: 'Tick the gifts to include first. Nothing was changed.',
      };
      renderGenerateScreen(root);
      return;
    }
    const lines = chosen
      .slice(0, 12)
      .map((f) => `• ${f.donorFullName}, ${f.isoDate}, ${formatMoney(f.amountCents)}: already has ${listSerials(f.serials)}`);
    if (chosen.length > 12) lines.push(`• and ${chosen.length - 12} more`);
    const ok = window.confirm(
      `Give a SECOND receipt for ${chosen.length === 1 ? 'this gift' : `these ${chosen.length} gifts`}?\n\n${lines.join(
        '\n'
      )}\n\nThe register already holds a receipt with the same donor, gift date and amount. Press OK only if ${
        chosen.length === 1 ? 'this is a different gift' : 'each of these is a different gift'
      } from the one already receipted. Press Cancel to leave ${chosen.length === 1 ? 'it' : 'them'} out.`
    );
    if (!ok) return;
    for (const f of chosen) state.includeAlreadyReceipted.add(f.rowId);
    state.generateFeedback = null;
    renderGenerateScreen(root);
  });

  // ---- Backup, restore and the last-serial question (D17 1c) ----
  const backupNow = async () => {
    try {
      const count = await downloadBackupFile();
      state.generateFeedback = {
        type: 'success',
        message: `Backup file downloaded: the profile and ${count} receipt${count === 1 ? '' : 's'}. Keep it outside this browser.`,
      };
    } catch (err) {
      state.generateFeedback = { type: 'error', message: `The backup file could not be made: ${err.message}` };
    }
    renderGenerateScreen(root);
  };
  root.querySelector('#btn-dl-backup')?.addEventListener('click', backupNow);
  root.querySelector('#btn-dl-backup-after-run')?.addEventListener('click', backupNow);

  root.querySelector('#file-restore-backup')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const backup = parseBackupJson(await file.text());
      await refreshRegisterState();
      state.restore = { fileName: file.name, backup, replaceProfile: false };
    } catch (err) {
      state.restore = { fileName: file.name, error: err.message };
    }
    state.generateFeedback = null;
    renderGenerateScreen(root);
  });

  root.querySelector('#chk-restore-profile')?.addEventListener('change', (e) => {
    if (!state.restore) return;
    state.restore.replaceProfile = e.target.checked;
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-restore-cancel')?.addEventListener('click', () => {
    state.restore = null;
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-restore-apply')?.addEventListener('click', async () => {
    const pending = state.restore;
    if (!pending || pending.error || pending.applying) return;
    if (
      isOtherOrganization(state.orgProfile, pending.backup.orgProfile) &&
      !window.confirm(
        `This backup belongs to ${pending.backup.orgProfile.legalName}, and this computer is set up for ${state.orgProfile.legalName}.\n\nThe receipts in it cannot be taken out of this register again. Press OK only if both are the same organization.`
      )
    ) {
      return;
    }
    pending.applying = true; // a second tap does nothing
    try {
      const done = await applyRestore({ db, backup: pending.backup, replaceProfile: pending.replaceProfile });
      state.restore = null;
      await refreshRegisterState();
      state.generateFeedback = {
        type: 'success',
        message: `Restored ${done.added} receipt${done.added === 1 ? '' : 's'} from ${pending.fileName}. ${
          done.alreadyHere > 0 ? `${done.alreadyHere} were already here and were left as they are. ` : ''
        }${done.profileFromFile ? 'The organization profile from the file is in use. ' : ''}The next receipt number is ${done.nextSequence}.`,
      };
    } catch (err) {
      pending.applying = false;
      await refreshRegisterState().catch(() => {});
      state.generateFeedback = { type: 'error', message: err.message };
    }
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-last-serial-save')?.addEventListener('click', async () => {
    const answer = parseLastSerialAnswer(root.querySelector('#inp-last-serial')?.value, state.orgProfile);
    if (!answer.ok) {
      state.generateFeedback = { type: 'error', message: answer.error };
      renderGenerateScreen(root);
      return;
    }
    const profile = await answerLastSerialQuestion(db, answer.sequence);
    await refreshRegisterState();
    state.generateFeedback = {
      type: 'success',
      message: `Numbering continues at ${formatSerial(profile.receiptPrefix, profile.nextSequence, profile.sequencePadding || 5)}.`,
    };
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-last-serial-none')?.addEventListener('click', async () => {
    await answerLastSerialQuestion(db, null);
    await refreshRegisterState();
    state.generateFeedback = null;
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-leave-out-all')?.addEventListener('click', () => {
    state.includeAlreadyReceipted = new Set();
    state.generateFeedback = null;
    renderGenerateScreen(root);
  });

  root.querySelector('#btn-dl-zip')?.addEventListener('click', () => {
    if (!state.lastRunResult) return;
    triggerDownload(
      state.lastRunResult.zipBytes,
      `Almsy_Receipts_${state.lastRunResult.runId}.zip`,
      'application/zip'
    );
    void afterBatchExport(root);
  });

  root.querySelector('#btn-dl-combined-pdf')?.addEventListener('click', () => {
    if (!state.lastRunResult) return;
    triggerDownload(
      state.lastRunResult.combinedPdfBytes,
      `FILE_COPY_Combined_${state.lastRunResult.runId}.pdf`,
      'application/pdf'
    );
    void afterBatchExport(root);
  });

  root.querySelector('#btn-see-supported')?.addEventListener('click', async () => {
    state.supportedPrompt = false;
    await dismissSupportedPrompt(db).catch(() => {});
    showSupportedPlan();
  });

  root.querySelector('#btn-dismiss-supported')?.addEventListener('click', async () => {
    state.supportedPrompt = false;
    root.querySelector('#supported-prompt')?.remove();
    await dismissSupportedPrompt(db).catch(() => {});
  });

  root.querySelector('#btn-dl-run-csv')?.addEventListener('click', () => {
    if (!state.lastRunResult) return;
    triggerDownload(
      state.lastRunResult.registerCsvText,
      `Receipt_Register_${state.orgProfile?.taxYear || 2026}.csv`,
      'text/csv;charset=utf-8'
    );
  });

  wireFind(root, 'register');
  root.querySelector('#btn-export-full-register')?.addEventListener('click', () => {
    const csv = exportRegisterCsv(state.registerEntries);
    triggerDownload(
      csv,
      `Receipt_Register_${state.orgProfile?.taxYear || 2026}.csv`,
      'text/csv;charset=utf-8'
    );
  });

  // Download individual receipt PDF from register (renders with VOID banner if status === 'VOID')
  root.querySelectorAll('[data-dl-single]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const serial = btn.dataset.dlSingle;
      const entry = state.registerEntries.find((e) => e.serialNumber === serial);
      if (!entry) return;
      try {
        // Re-render from the register snapshot taken at issue time (org name/address/reg no.,
        // signer, payment method, consolidated gifts) so a later profile edit cannot alter
        // what an already-issued receipt says. Logo/signature images come from the current profile.
        const snap = entry.receiptSnapshot || {};
        const model = buildReceiptModel({
          orgProfile: {
            ...state.orgProfile,
            receiptType: entry.receiptType,
            legalName: snap.charityName || state.orgProfile.legalName,
            address: snap.charityAddress || state.orgProfile.address,
            registrationNumber:
              entry.receiptType === 'official'
                ? snap.registrationNumber || state.orgProfile.registrationNumber
                : '',
            placeOfIssue: entry.placeOfIssue || state.orgProfile.placeOfIssue,
            authorizedSignerName: snap.authorizedSignerName || state.orgProfile.authorizedSignerName,
            authorizedSignerTitle: snap.authorizedSignerTitle ?? state.orgProfile.authorizedSignerTitle,
            aggregationMode: snap.aggregationMode || 'per-gift',
            includeDuplicateStub: snap.includeDuplicateStub ?? state.orgProfile.includeDuplicateStub,
          },
          item: {
            donorFullName: entry.donorName,
            donorAddress: entry.donorAddress,
            amountCents: entry.amountCents,
            giftDateOrYear: entry.giftDateOrYear,
            method: entry.paymentMethod || 'Cash',
            giftCount: snap.giftCount || 1,
            gifts: snap.gifts || [],
            status: entry.status,
          },
          serialNumber: entry.serialNumber,
          issueDate: entry.issueDate,
        });
        const pdfBytes = await renderSingleReceiptPdf(model);
        triggerDownload(pdfBytes, `${entry.serialNumber}.pdf`, 'application/pdf');
      } catch (err) {
        state.generateFeedback = {
          type: 'error',
          message: `Failed to render PDF for ${serial}: ${err.message}`,
        };
        renderGenerateScreen(root);
      }
    });
  });

  // Void receipt in register (never reuses or decrements serial number)
  root.querySelectorAll('[data-void-serial]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const serial = btn.dataset.voidSerial;
      const ok = window.confirm(
        `Mark receipt ${serial} as VOID?\n\nThis is permanent: the receipt stays in the register as VOID and its serial number is never reused. Issue a new receipt if the donor needs a corrected one.`
      );
      if (!ok) return;
      await voidReceipt(db, serial, 'Voided in register by treasurer');
      await refreshRegisterState();
      state.generateFeedback = {
        type: 'success',
        message: `Receipt ${serial} marked VOID in permanent register. Serial number ${serial} is permanently retired and will never be reused.`,
      };
      renderGenerateScreen(root);
    });
  });
}

/** After a batch export (ZIP or combined PDF): one gentle Supported plan note, unless it was closed before. */
async function afterBatchExport(root) {
  if (state.supportedPrompt || root.querySelector('#supported-prompt')) return;
  if (!(await shouldShowSupportedPrompt(db))) return;
  state.supportedPrompt = true;
  if (state.step === 'generate') renderGenerateScreen(root);
}

/** Open the Organization Profile screen at the Supported plan card. */
function showSupportedPlan() {
  state.step = 'profile';
  render();
  document.getElementById('supported-plan')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFatal(err) {
  const root = document.getElementById('app-root');
  if (!root) return;
  root.innerHTML = `
    <div class="card" style="border-left:5px solid var(--red);">
      <h2>Almsy Desk could not start</h2>
      <p class="card-subtitle">${escapeHtml(err && err.message ? err.message : String(err))}</p>
      <p class="hint">Nothing was lost: your profile and receipt register stay in this browser's local storage. Reload to try again. If it keeps happening, close other Almsy tabs or windows first.</p>
      <div style="margin-top:14px;">
        <button type="button" class="btn btn-primary" id="btn-reload-app">Reload</button>
      </div>
    </div>`;
  root.querySelector('#btn-reload-app')?.addEventListener('click', () => window.location.reload());
}

if (typeof document !== 'undefined') {
  init().catch(renderFatal);
}
