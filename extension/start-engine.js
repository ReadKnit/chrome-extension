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

// Chrome can list the document before its message listener is installed.
// Probe with the requested snapshot so a restart cannot invalidate a separate
// readiness check. Never replay a command that could change data.
export async function startEngine(probe = { to: 'engine', command: 'ready' }) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (!(await contexts()).length) {
      await navigator.locks.request('start-library-engine', createEngine);
    }
    const answer = await chrome.runtime.sendMessage(probe).catch((error) => {
      if (!/receiving end does not exist|message (port|channel) closed/i.test(error.message)) throw error;
      return null;
    });
    // A popup can be newer than the offscreen document that owns the job.
    // Older engines answer session requests but ignore this optional snapshot.
    if (!answer && probe.command === 'fetchLinks') return { value: undefined };
    if (answer && (probe.command !== 'ready' || answer.value === true)) return answer;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('The library engine did not finish starting. Reopen ReadKnit to try again.');
}
