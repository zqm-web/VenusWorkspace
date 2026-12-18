// Keep the search draft independent from the skill confirmed by Unity.
function createClockSkillPicker(field, selectSkill) {
  const trigger = field('skill'), menu = field('menu'), search = field('search');
  const list = field('options'), wrapper = field('picker');
  let catalog = [], selected = 0, saved = new Set(), active = -1;
  let signature = '';

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }
  function highlight(index, scroll = false) {
    const rows = list.querySelectorAll('[role=option]');
    rows[active]?.classList.remove('highlight');
    active = index;
    const row = rows[index];
    if (!row) {
      search.removeAttribute('aria-activedescendant');
      return;
    }
    row.classList.add('highlight');
    search.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({block:'nearest'});
  }
  function draw() {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = catalog.filter(s => (s.title+' '+s.id).toLocaleLowerCase().includes(query));
    const groups = [matches.filter(s => saved.has(s.id)), matches.filter(s => !saved.has(s.id))];
    list.replaceChildren();
    active = -1;
    groups.forEach((items, index) => {
      if (!items.length) return;
      const group = document.createElement('div');
      group.setAttribute('role','group');
      const title = document.createElement('div');
      title.className = 'clock-group-label';
      title.id = 'clock-skill-group-'+index;
      title.textContent = index ? '技能目录' : '本工程已设位置';
      group.setAttribute('aria-labelledby', title.id);
      group.append(title);
      for (const skill of items) {
        const row = document.createElement('div'), name = document.createElement('span');
        const id = document.createElement('small');
        row.id = 'clock-choice-'+skill.id;
        row.dataset.skillId = skill.id;
        row.setAttribute('role','option');
        row.setAttribute('aria-selected',String(skill.id===selected));
        name.textContent = skill.title || '未命名技能';
        id.textContent = skill.id;
        row.append(name,id);
        group.append(row);
      }
      list.append(group);
    });
    field('noResults').hidden = matches.length!==0;
    const rows = [...list.querySelectorAll('[role=option]')];
    const current = query ? -1 : rows.findIndex(r => Number(r.dataset.skillId)===selected);
    highlight(current>=0 ? current : rows.length ? 0 : -1);
    list.scrollTop = 0;
  }
  function open() {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    search.value = '';
    draw();
    search.focus();
  }
  function choose(row) {
    if (!row) return;
    const id = Number(row.dataset.skillId);
    close(true);
    if (id!==selected) selectSkill(id);
  }
  trigger.onclick = () => menu.hidden ? open() : close(true);
  trigger.onkeydown = event => {
    if (event.key==='ArrowDown') { event.preventDefault(); open(); }
  };
  search.oninput = draw;
  search.onkeydown = event => {
    if (event.isComposing || event.keyCode===229) return;
    const rows = list.querySelectorAll('[role=option]');
    if (event.key==='Escape') {
      event.preventDefault(); event.stopPropagation(); close(true);
    } else if (event.key==='Enter') {
      event.preventDefault(); choose(rows[active]);
    } else if (rows.length && ['ArrowUp','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      highlight(Math.max(0, Math.min(rows.length-1, active+(event.key==='ArrowDown'?1:-1))), true);
    }
  };
  list.onmousedown = event => event.preventDefault();
  list.onclick = event => choose(event.target.closest('[role=option]'));
  document.addEventListener('pointerdown', e => { if (!wrapper.contains(e.target)) close(); });
  wrapper.addEventListener('focusout', e => { if (!wrapper.contains(e.relatedTarget)) close(); });
  return {
    close,
    update(skills, skillId, records) {
      catalog = skills; selected = skillId;
      const item = skills.find(s => s.id===selected);
      field('skillTitle').textContent = item?.title || (selected?'未命名技能':'选择技能');
      field('skillNumber').textContent = selected || '';
      trigger.disabled = !catalog.length;
      saved = new Set(records.map(r=>r.skill));
      if (!menu.hidden) {
        const next = JSON.stringify([skills, selected, [...saved]]);
        if (signature && next!==signature) draw();
        signature = next;
      } else signature = '';
    }
  };
}
