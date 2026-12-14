// One observer and four workers per displayed page. A small vertical margin
// warms the next row. Scrolling past a queued item drops it before any fetch.
export function visibleThumbnails(root, library) {
  const controller = new AbortController(), targets = new Map(), pending = new Set(), jobs = new Map();
  let active = 0;
  function show(job) {
    for (const img of job.images) {
      if (!job.url) img.dispatchEvent(new Event('error'));
      else { img.src = job.url; img.alt = ''; }
    }
  }
  function pump() {
    while (active < 4 && pending.size && !controller.signal.aborted) {
      const job = pending.values().next().value;
      pending.delete(job);
      if (!job.images.size) continue;
      job.started = true;
      active++;
      library.thumbnail(job.row,controller.signal).then(blob => {
        if (blob && !controller.signal.aborted) job.url = URL.createObjectURL(blob);
      }).catch(() => { /* An unavailable thumbnail never triggers a source download. */ })
        .finally(() => {
          active--;
          job.done = true;
          if (!controller.signal.aborted) { show(job); pump(); }
        });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) {
      const job = targets.get(target);
      if (!job) continue;
      if (isIntersecting) {
        job.images.add(target);
        if (!job.started) pending.add(job);
        if (job.done) show(job);
      } else job.images.delete(target);
    }
    pump();
  }, {root,rootMargin:'160px 0px'});
  return {
    add(img,row) {
      const key = JSON.stringify([row.thumbFileId,row.docId ?? row.id,row.revisionId]);
      if (!jobs.has(key)) jobs.set(key,{row,images:new Set()});
      targets.set(img,jobs.get(key));
      observer.observe(img);
    },
    close() {
      controller.abort();
      observer.disconnect();
      targets.clear();
      for (const job of jobs.values()) if (job.url) URL.revokeObjectURL(job.url);
    },
  };
}
