export async function press(page, button) {
  const rect = await button.boundingBox();
  if (!rect) throw new Error('The recorded control is not visible.');
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 20 });
  await page.waitForTimeout(250);
  await button.click();
}

// A CDP screencast omits the OS pointer. Show a pointer at the recorded mouse
// coordinates so the viewer can follow which actual control receives each click.
export async function showPointer(page) {
  await page.evaluate(() => {
    const cursor = document.createElement('div');
    Object.assign(cursor.style, {
      position: 'fixed', top: 0, left: 0, zIndex: 2147483647, pointerEvents: 'none',
      width: '18px', height: '24px', opacity: 0, filter: 'drop-shadow(0 1px 2px #000a)',
    });
    const shape = document.createElement('div');
    Object.assign(shape.style, {
      width: '100%', height: '100%', background: '#fff',
      clipPath: 'polygon(4% 1%, 92% 57%, 56% 61%, 78% 93%, 58% 100%, 38% 68%, 10% 89%)',
    });
    cursor.append(shape);
    document.body.append(cursor);
    document.addEventListener('pointermove', e => {
      cursor.style.opacity = 1;
      cursor.style.transform = `translate3d(${e.clientX}px,${e.clientY}px,0)`;
    }, true);
  });
}
