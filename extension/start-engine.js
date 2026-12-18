const framesRule = () => ({
  id: 1,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    responseHeaders: [
      { header: 'x-frame-options', operation: 'remove' },
      { header: 'content-security-policy', operation: 'remove' },
      { header: 'cross-origin-embedder-policy', operation: 'set', value: 'credentialless' },
      { header: 'cross-origin-resource-policy', operation: 'set', value: 'cross-origin' },
    ],
  },
  condition: { resourceTypes: ['sub_frame'], initiatorDomains: [chrome.runtime.id], tabIds: [chrome.tabs.TAB_ID_NONE] },
});

const contexts = () => chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });

async function createEngine() {
  // A popup, library tab and scheduled background task may all start at once.
  if ((await contexts()).length) return;
  const rule = framesRule();
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [rule.id], addRules: [rule] });
  await chrome.offscreen.createDocument({
    url: 'engine.html',
    reasons: ['WORKERS', 'DOM_SCRAPING'],
    justification: 'Runs the ReadKnit book engine in Web Workers and renders dynamic pages in hidden frames while no extension page is open.',
  });
}

export async function startEngine() {
  if (!(await contexts()).length) {
    await navigator.locks.request('start-library-engine', createEngine);
  }
  // Chrome can list the document before its message listener is installed.
  for (let attempt = 0; attempt < 50; attempt++) {
    const answer = await chrome.runtime.sendMessage({ to: 'engine', command: 'ready' }).catch(() => null);
    if (answer?.value === true) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('The library engine did not finish starting. Reopen ReadKnit to try again.');
}
