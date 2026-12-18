const assert = require('node:assert/strict');

async function assertCenteredDialog(dialog) {
  const result = await dialog.evaluate(el => {
    const box = el.getBoundingClientRect();
    const [cancel,confirm] = [...el.querySelectorAll('.ws-dialog-actions button')].map(b => b.getBoundingClientRect());
    return {x:box.x,y:box.y,right:box.right,bottom:box.bottom,
      centerX:box.x+box.width/2,centerY:box.y+box.height/2,
      viewportX:innerWidth/2,viewportY:innerHeight/2,
      cancelTop:cancel.top,confirmTop:confirm.top, cancelRight:cancel.right, confirmLeft:confirm.left};
  });
  assert.ok(Math.abs(result.centerX-result.viewportX)<=2,JSON.stringify(result));
  assert.ok(Math.abs(result.centerY-result.viewportY)<=2,JSON.stringify(result));
  assert.ok(result.x>=12 && result.y>=12 && result.right<=result.viewportX*2-12 && result.bottom<=result.viewportY*2-12,
    JSON.stringify(result));
  assert.ok(Math.abs(result.cancelTop-result.confirmTop)<=2 && result.cancelRight<result.confirmLeft,JSON.stringify(result));
}

module.exports = {assertCenteredDialog};
