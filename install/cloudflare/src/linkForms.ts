export function commitOpenLinkForms(root: ParentNode = document): number {
  const hosts = [...root.querySelectorAll<HTMLElement>(".bn-form-popover")];
  let committed = 0;
  for (const host of hosts) {
    const form = host instanceof HTMLFormElement ? host : host.querySelector("form");
    const urlInput = host.querySelector<HTMLInputElement>("input[name='url'], input");
    if (!urlInput || !urlInput.value.trim()) continue;
    if (form) {
      // A closing popover can outlive its React handler. Native submission
      // would navigate to the page with the private URL and title as a query.
      // Only notify the editor, even during a resize or pagehide.
      const submit = new SubmitEvent("submit", { bubbles: true, cancelable: true });
      // Gecko can perform the default action even on a synthetic submit.
      submit.preventDefault();
      form.dispatchEvent(submit);
      committed += 1;
      continue;
    }
    urlInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    committed += 1;
  }
  return committed;
}
