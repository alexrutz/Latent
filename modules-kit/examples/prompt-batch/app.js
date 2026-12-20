/* Prompt batch: one job per line, on the workflow chosen. */
(async function () {
  await latent.ready();
  const select = document.getElementById('workflow');
  const prompts = document.getElementById('prompts');
  const jobs = document.getElementById('jobs');

  // Everything read first, then the form filled in one go: filling the list
  // and restoring the last choice a moment later let a choice made in between
  // be overwritten.
  const [workflows, remembered, lastPrompts] = await Promise.all([
    latent.workflows.list(),
    latent.storage.get('lastWorkflow'),
    latent.storage.get('lastPrompts'),
  ]);
  for (const workflow of workflows) {
    // Only workflows that take a prompt make sense here.
    if (!workflow.inputs.some((input) => input.name === 'prompt')) continue;
    const option = document.createElement('option');
    option.value = workflow.id;
    option.textContent = workflow.name;
    select.appendChild(option);
  }
  // Only a workflow that still exists; a removed one would blank the choice.
  if (remembered && workflows.some((workflow) => workflow.id === remembered)) {
    select.value = remembered;
  }
  prompts.value = lastPrompts || '';

  document.getElementById('vary').onclick = async () => {
    const first = prompts.value.split('\n').find((line) => line.trim());
    if (!first) return latent.ui.toast('Write a first line to vary.');
    latent.ui.toast('Asking the LLM…');
    const answer = await latent.llm.ask(
      'Write 3 variations of this image prompt, one per line, nothing else:\n' + first,
      { system: 'You write short, vivid image prompts.' },
    );
    prompts.value +=
      '\n' +
      answer
        .split('\n')
        .filter((line) => line.trim())
        .join('\n');
  };

  document.getElementById('run').onclick = async () => {
    const lines = prompts.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) return latent.ui.toast('Write at least one prompt.');
    if (lines.length > 5 && !(await latent.ui.confirm('Queue ' + lines.length + ' runs?'))) return;
    await latent.storage.set('lastWorkflow', select.value);
    await latent.storage.set('lastPrompts', prompts.value);
    for (const line of lines) {
      const row = document.createElement('div');
      row.className = 'job card';
      const picture = document.createElement('img');
      const text = document.createElement('p');
      text.textContent = 'queued · ' + line;
      row.append(picture, text);
      jobs.prepend(row);
      try {
        const { jobs: ids } = await latent.jobs.submit({
          workflow: select.value,
          inputs: { prompt: line },
        });
        latent.jobs
          .wait(ids[0], { onUpdate: (job) => (text.textContent = job.status + ' · ' + line) })
          .then((job) => {
            if (job.files[0]) picture.src = job.files[0].thumbUrl;
            picture.onerror = () => job.files[0] && (picture.src = job.files[0].url);
            if (job.error) text.textContent = 'failed · ' + job.error;
          });
      } catch (error) {
        text.textContent = 'not queued · ' + error.message;
        console.error(error);
      }
    }
  };
})();
