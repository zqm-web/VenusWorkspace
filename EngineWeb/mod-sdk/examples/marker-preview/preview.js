'use strict';
document.querySelector('#load').onclick = async () => {
  const output = document.querySelector('#result');
  try { const {markers} = await VenusModHost.readSelectedMarkers();
    output.textContent = markers.length ? markers.map(m => m.description).join('\n') : '没有选中的循环标记';
  } catch (e) { output.textContent = e.message; }
};
