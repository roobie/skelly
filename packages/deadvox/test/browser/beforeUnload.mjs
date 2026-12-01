/**
 * Lets a browser stage leave live play after its navigation reaches the game's confirmation.
 * @param {import('playwright').Page} page
 */
export const acceptBeforeUnload = (page) => {
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'beforeunload') {
      void dialog.accept();
    }
  });
};
