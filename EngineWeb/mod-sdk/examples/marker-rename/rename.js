'use strict';
const find = id => document.getElementById(id);
find('load').onclick = async () => {
  const list = find('target'); list.replaceChildren();
  try { const {markers} = await VenusModHost.readSelectedMarkers();
    for (const {ref,description} of markers) list.add(new Option(description,ref));
    find('result').textContent = markers.length ? '请选择一个目标' : '没有选中的循环标记';
  } catch (e) { find('result').textContent = e.message; }
};
find('apply').onclick = async () => {
  try { const result = await VenusModHost.renameMarker(find('target').value,find('name').value);
    find('result').textContent = result.changed ? '已改名' : '无需改动';
    find('target').replaceChildren();
  } catch (e) { find('result').textContent = e.message; }
};
