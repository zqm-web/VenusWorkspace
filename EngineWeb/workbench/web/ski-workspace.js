window.addEventListener('message', event => {
  if (event.source !== parent || !['null', 'file://'].includes(event.origin)) return;
  const selected = document.getElementById(event.data?.showTool);
  if (!event.data?.hideTools && !selected?.matches('iframe[data-src]')) return;
  for (const frame of document.querySelectorAll('iframe[data-src]')) {
    if (frame.id === 'xy-performance' && frame !== selected && !frame.hidden && frame.hasAttribute('src')) {
      frame.contentWindow.postMessage({type:'xy-deactivate'}, location.origin);
    }
    frame.hidden = frame !== selected;
    if (!frame.hidden && !frame.hasAttribute('src')) frame.src = frame.dataset.src;
  }
});
