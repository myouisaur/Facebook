// ==UserScript==
// @name         [Facebook] Reel Downloader
// @namespace    https://github.com/myouisaur/Facebook
// @icon         https://www.facebook.com/favicon.ico
// @version      8.2
// @description  Adds a button to Facebook reels and videos that downloads them in the highest available quality.
// @author       Xiv
// @match        *://*.facebook.com/*
// @match        *://fdownloader.net/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_openInTab
// @grant        window.close
// @run-at       document-idle
// @noframes
// @updateURL    https://myouisaur.github.io/Facebook/reel-downloader.user.js
// @downloadURL  https://myouisaur.github.io/Facebook/reel-downloader.user.js
// ==/UserScript==

(function() {
    'use strict';

    if (window.__fbReelDownloaderRunning) return;
    window.__fbReelDownloaderRunning = true;

    // ==========================================
    // CENTRALIZED CONFIGURATION
    // ==========================================
    const CONFIG = {
        DEBUG: false,
        LOG_PREFIX: '[FB Reel Downloader]',
        FDOWNLOADER_URL: 'https://fdownloader.net/en',
        STORED_LINK_KEY: 'fb_stored_link',

        // Feature flags
        CLOSE_TAB_AFTER_DOWNLOAD: true,
        OPEN_TAB_IN_BACKGROUND: true,

        // Timing (ms)
        DEBOUNCE_TIME_MS: 2000,
        OBSERVER_TIMEOUT_MS: 10000,
        OPTIONS_WAIT_MS: 30000,
        RENDER_WAIT_MS: 120000,
        TAB_CLOSE_DELAY_MS: 2500,
        OBSERVER_DEBOUNCE_MS: 150,

        SVG_PATHS: {
            DOWNLOAD: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
            SUCCESS: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
            ERROR: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z'
        },

        // Tab titles shown during/after automation (icons so state is not color-only)
        MESSAGES: {
            PROCESSING:     '⏳ Processing...',
            RENDERING:      '⚙️ Rendering...',
            DOWNLOADING:    '⬇️ Downloading...',
            NO_OPTIONS:     '❌ No MP4 Options Found',
            RENDER_TIMEOUT: '❌ Render Timed Out',
            ELEMENT_TIMEOUT:'❌ Element Timeout'
        },

        selectors: {
            fdown: {
                input: ['#s_input', '.search__input'],
                submit: ['button.btn-red[onclick*="ksearchvideo"]', '#btn-submit', '.search__button', 'button.btn-red'],
                resultRows: ['#fbdownloader tr', 'table tr'],
                qualityCell: 'td.video-quality',
                directLink: 'a.download-link-fb',
                renderBtn: 'button[onclick*="convertFile"][onclick*="mp4"]',
                finalLink: ['#btn_convert_dl', 'a.btn-convert-dl']
            }
        }
    };

    function log(...args) {
        if (CONFIG.DEBUG) console.log(CONFIG.LOG_PREFIX, ...args);
    }

    function warn(...args) {
        console.warn(CONFIG.LOG_PREFIX, ...args);
    }

    // Modern FDownloader Utilities
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    function createError(code, detail) {
        return Object.assign(new Error(detail || code), { code });
    }

    const domUtils = {
        simulateClick: (element) => {
            if (!element) return;
            element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            element.click();
        },
        setInputValue: (inputEl, value) => {
            try {
                const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                if (nativeSetter) nativeSetter.call(inputEl, value);
                else inputEl.value = value;

                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
            } catch (e) {
                warn('Failed to inject value into input', e);
            }
        },
        isVisible: (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)),

        queryAllFirst: (selectors) => {
            for (const selector of [].concat(selectors)) {
                const found = document.querySelectorAll(selector);
                if (found.length) return Array.from(found);
            }
            return [];
        },

        // `check` returns a truthy value to resolve, or throws to reject early
        waitFor: (check, { timeoutMs = 15000, timeoutCode = 'ELEMENT_TIMEOUT', label = 'the page element' } = {}) => {
            return new Promise((resolve, reject) => {
                let observer = null;
                let timer = null;
                let debounce = null;
                let settled = false;

                const finish = (fn, value) => {
                    if (settled) return;
                    settled = true;
                    observer?.disconnect();
                    clearTimeout(timer);
                    clearTimeout(debounce);
                    fn(value);
                };

                const evaluate = () => {
                    try {
                        const result = check();
                        if (result) finish(resolve, result);
                    } catch (error) {
                        finish(reject, error);
                    }
                };

                evaluate();
                if (settled) return;

                observer = new MutationObserver(() => {
                    if (debounce) return;
                    debounce = setTimeout(() => {
                        debounce = null;
                        evaluate();
                    }, CONFIG.OBSERVER_DEBOUNCE_MS);
                });
                observer.observe(document.documentElement, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['style', 'href', 'class']
                });

                timer = setTimeout(() => {
                    finish(reject, createError(timeoutCode, `Timed out waiting for ${label}. The site layout may have changed.`));
                }, timeoutMs);
            });
        },

        waitForElement: (selectors, timeoutMs = 15000) => {
            const selectorArray = Array.isArray(selectors) ? selectors : [selectors];
            return new Promise((resolve, reject) => {
                const checkElements = () => {
                    for (const sel of selectorArray) {
                        const el = document.querySelector(sel);
                        if (el) return el;
                    }
                    return null;
                };

                const initial = checkElements();
                if (initial) return resolve(initial);

                const observer = new MutationObserver((_, obs) => {
                    const found = checkElements();
                    if (found) {
                        obs.disconnect();
                        clearTimeout(timer);
                        resolve(found);
                    }
                });

                observer.observe(document.body, { childList: true, subtree: true });

                const timer = setTimeout(() => {
                    observer.disconnect();
                    reject(new Error(`Element(s) '${selectorArray.join(', ')}' not found`));
                }, timeoutMs);
            });
        }
    };

    // ==========================================
    // CORE INITIALIZATION
    // ==========================================
    function init() {
        if (window.location.hostname.includes('facebook.com')) {
            log('Initializing Facebook route tracker...');

            const styleId = 'fb-dl-styles';
            if (!document.getElementById(styleId)) {
                const style = document.createElement('style');
                style.id = styleId;
                style.textContent = `
                    #fb-dl-btn { width: 40px; height: 40px; background-color: var(--secondary-button-background, rgba(255, 255, 255, 0.1)); color: var(--primary-icon, #E5E7EB); border-radius: 50%; display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 9999; transition: background-color 0.2s ease, opacity 0.2s ease, transform 0.1s ease; user-select: none; flex-shrink: 0; margin-right: 8px; box-sizing: border-box; }
                    #fb-dl-btn:focus-visible { outline: 2px solid #1877F2; outline-offset: 2px; }
                    #fb-dl-btn:not(.fb-dl-disabled):hover { background-color: var(--secondary-button-background-floating, rgba(255, 255, 255, 0.25)); transform: scale(1.05); }
                    #fb-dl-btn.fb-dl-disabled { opacity: 0.6; cursor: not-allowed; transform: scale(0.95); }
                    #fb-dl-btn svg { width: 20px; height: 20px; fill: currentColor; pointer-events: none; }
                    #fb-dl-btn.fb-dl-success { background-color: #E5E7EB !important; color: #1A1A1A !important; }
                    #fb-dl-btn.fb-dl-error { background-color: #dc3545 !important; color: #ffffff !important; }
                `;
                document.head.appendChild(style);
            }

            setupZeroOverheadUrlTracker();
            checkCurrentRoute();
        } else if (window.location.hostname.includes('fdownloader.net')) {
            log('Initializing FDownloader logic...');
            initFDownloader();
        }
    }

    // ==========================================
    // FACEBOOK UI LOGIC (Untouched strictly from v7.6)
    // ==========================================
    function setupZeroOverheadUrlTracker() {
        const originalPushState = history.pushState;
        const originalReplaceState = history.replaceState;

        history.pushState = function() {
            originalPushState.apply(this, arguments);
            window.dispatchEvent(new Event('locationchange'));
        };

        history.replaceState = function() {
            originalReplaceState.apply(this, arguments);
            window.dispatchEvent(new Event('locationchange'));
        };

        window.addEventListener('popstate', () => {
            setTimeout(() => window.dispatchEvent(new Event('locationchange')), 50);
        });
        window.addEventListener('locationchange', checkCurrentRoute);
    }

    function checkCurrentRoute() {
        const path = window.location.pathname;
        const isTargetPage = path.startsWith('/reel/') || path.startsWith('/reels/') || path.includes('/videos/') || path.startsWith('/watch/');

        requestAnimationFrame(() => {
            if (isTargetPage) {
                ensureButtonInHeader();
            } else {
                removeButton();
            }
        });
    }

    function ensureButtonInHeader() {
        if (document.getElementById('fb-dl-btn')) return;
        const menuBtn = document.querySelector('div[aria-label="Facebook menu"]');
        if (menuBtn) {
            injectButton(menuBtn);
        } else {
            waitForMenuButtonAndInject();
        }
    }

    function waitForMenuButtonAndInject() {
        log('Menu button not found yet, setting up observer...');
        const observer = new MutationObserver((mutations, obs) => {
            const menuBtn = document.querySelector('div[aria-label="Facebook menu"]');
            if (menuBtn) {
                obs.disconnect();
                clearTimeout(timeoutId);
                injectButton(menuBtn);
            }
        });

        observer.observe(document.body, { childList: true, subtree: true });
        const timeoutId = setTimeout(() => {
            observer.disconnect();
            warn('Observer timed out waiting for the Facebook Menu button.');
        }, CONFIG.OBSERVER_TIMEOUT_MS);
    }

    function injectButton(menuBtn) {
        if (document.getElementById('fb-dl-btn')) return;

        const targetContainer = menuBtn.closest('span');
        if (!targetContainer || !targetContainer.parentElement) {
            warn('Could not find suitable parent container for header injection.');
            return;
        }

        const button = document.createElement('div');
        button.id = 'fb-dl-btn';
        button.title = 'Download via FDownloader';
        button.dataset.clicking = "false";
        button.tabIndex = 0;
        button.setAttribute('role', 'button');
        button.setAttribute('aria-label', 'Download Facebook Video');

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', CONFIG.SVG_PATHS.DOWNLOAD);
        svg.appendChild(path);

        button.appendChild(svg);

        button.addEventListener('click', async function(e) {
            e.preventDefault();
            e.stopPropagation();
            await handleButtonClick(this, path);
        });

        button.addEventListener('keydown', async function(e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                await handleButtonClick(this, path);
            }
        });

        targetContainer.parentElement.insertBefore(button, targetContainer);
        log('Download button injected into header');
    }

    function removeButton() {
        const btn = document.getElementById('fb-dl-btn');
        if (btn) {
            btn.remove();
            log('Download button removed');
        }
    }

    async function handleButtonClick(clickedButton, pathElement) {
        if (clickedButton.dataset.clicking === "true") return;

        requestAnimationFrame(() => {
            clickedButton.dataset.clicking = "true";
            clickedButton.classList.add('fb-dl-disabled');
        });

        let rawUrl = window.location.href;
        let cleanUrl = rawUrl;

        // NEW: Deep URL Scrubbing
        if (rawUrl.includes('/watch/')) {
            try {
                const urlObj = new URL(rawUrl);
                const videoId = urlObj.searchParams.get('v');
                if (videoId) cleanUrl = urlObj.origin + urlObj.pathname + '?v=' + videoId;
            } catch (e) {
                warn("Failed to parse watch URL, using raw", e);
            }
        } else {
            cleanUrl = rawUrl.split(/[?#]/)[0]; // Safely strip ALL tracking queries and hashes
        }

        // NEW: Timestamped payload for stale-click prevention
        const payload = JSON.stringify({ url: cleanUrl, time: Date.now() });

        try { GM_setValue(CONFIG.STORED_LINK_KEY, payload); }
        catch (e) { warn('Failed to save to GM storage', e); }

        requestAnimationFrame(() => {
            clickedButton.classList.add('fb-dl-success');
            pathElement.setAttribute('d', CONFIG.SVG_PATHS.SUCCESS);

            setTimeout(() => {
                GM_openInTab(CONFIG.FDOWNLOADER_URL, { active: !CONFIG.OPEN_TAB_IN_BACKGROUND, insert: true });
            }, 150);
        });

        setTimeout(() => {
            requestAnimationFrame(() => {
                clickedButton.classList.remove('fb-dl-success', 'fb-dl-error', 'fb-dl-disabled');
                pathElement.setAttribute('d', CONFIG.SVG_PATHS.DOWNLOAD);
                clickedButton.dataset.clicking = "false";
            });
        }, CONFIG.DEBOUNCE_TIME_MS);
    }

    // ==========================================
    // FDOWNLOADER LOGIC
    // ==========================================
    function setStatus(key) {
        document.title = CONFIG.MESSAGES[key] || CONFIG.MESSAGES.ELEMENT_TIMEOUT;
    }

    // "1080p" -> 1080, "720p (HD)" -> 720. Returns null when no height is found.
    function parseQualityHeight(text) {
        const match = /(\d{3,4})\s*p/i.exec(text || '');
        return match ? parseInt(match[1], 10) : null;
    }

    function hasRealHref(el) {
        return /^https?:\/\//i.test(el?.getAttribute('href') || '');
    }

    // Only MP4 rows have a direct link or an mp4 Render button, so MP3 rows are skipped automatically
    function collectMp4Options() {
        const sel = CONFIG.selectors.fdown;
        const options = [];

        for (const row of domUtils.queryAllFirst(sel.resultRows)) {
            const labelCell = row.querySelector(sel.qualityCell);
            if (!labelCell) continue;

            const directLink = row.querySelector(sel.directLink);
            const renderBtn = row.querySelector(sel.renderBtn);
            const isDirect = hasRealHref(directLink);
            const action = isDirect ? directLink : renderBtn;
            if (!action) continue;

            const height = parseQualityHeight(labelCell.textContent);
            if (!height) {
                warn(`Could not read the quality label "${labelCell.textContent.trim()}"; skipping that row.`);
                continue;
            }

            options.push({ action, height, needsRender: !isDirect, label: labelCell.textContent.trim() });
        }
        return options;
    }

    // Rows are not sorted by quality, so compare all of them. On a tie, prefer the one that needs no render.
    function pickHighestQuality(options) {
        return options.reduce((best, current) => {
            if (current.height !== best.height) return current.height > best.height ? current : best;
            return (best.needsRender && !current.needsRender) ? current : best;
        });
    }

    function findFinalLink() {
        const link = CONFIG.selectors.fdown.finalLink
            .map(selector => document.querySelector(selector))
            .find(Boolean);
        return (hasRealHref(link) && domUtils.isVisible(link)) ? link : null;
    }

    function finishDownload(clickTarget) {
        setStatus('DOWNLOADING');
        domUtils.simulateClick(clickTarget);

        if (CONFIG.CLOSE_TAB_AFTER_DOWNLOAD && typeof window.close === 'function') {
            setTimeout(() => window.close(), CONFIG.TAB_CLOSE_DELAY_MS);
        }
    }

    async function downloadBestOption() {
        const options = await domUtils.waitFor(
            () => { const found = collectMp4Options(); return found.length ? found : null; },
            { timeoutMs: CONFIG.OPTIONS_WAIT_MS, timeoutCode: 'NO_OPTIONS', label: 'the list of MP4 download options' }
        );

        const best = pickHighestQuality(options);
        log(`Selected ${best.label} out of ${options.length} MP4 options (render needed: ${best.needsRender})`);

        if (!best.needsRender) {
            finishDownload(best.action);
            return;
        }

        setStatus('RENDERING');
        domUtils.simulateClick(best.action);

        const finalLink = await domUtils.waitFor(findFinalLink, {
            timeoutMs: CONFIG.RENDER_WAIT_MS,
            timeoutCode: 'RENDER_TIMEOUT',
            label: 'the rendered download button'
        });
        finishDownload(finalLink);
    }

    function initFDownloader() {
        const executeDownload = async () => {
            let rawData = null;
            try { rawData = GM_getValue(CONFIG.STORED_LINK_KEY); } catch(e) {}
            if (!rawData) return;

            let url = null;
            try {
                // NEW: Validate timestamp to prevent executing stale clicks
                const parsed = JSON.parse(rawData);
                if (Date.now() - parsed.time > 60000) {
                    log('Discarded stale link (older than 60s).');
                    try { GM_setValue(CONFIG.STORED_LINK_KEY, null); } catch(e) {}
                    return;
                }
                url = parsed.url;
            } catch (e) {
                url = rawData; // Fallback just in case older string data exists
            }

            if (!url) return;

            log('Starting automated processing for:', url);
            try { GM_setValue(CONFIG.STORED_LINK_KEY, null); } catch(e) {}

            try {
                setStatus('PROCESSING');
                const input = await domUtils.waitForElement(CONFIG.selectors.fdown.input);
                const submitBtn = await domUtils.waitForElement(CONFIG.selectors.fdown.submit);

                domUtils.setInputValue(input, url);
                await sleep(300);
                domUtils.simulateClick(submitBtn);

                await downloadBestOption();
            } catch (error) {
                setStatus(error.code || 'ELEMENT_TIMEOUT');
                warn('Automation aborted:', error.message);
            }
        };

        executeDownload();
    }

    init();

})();
