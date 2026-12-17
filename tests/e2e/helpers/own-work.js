// MyWork remains a route for existing links. The centre action now opens the form.
async function openOwnWork(page) {
  await page.getByTestId('bottom-nav-feed').click();
  await page.getByTestId('feed-menu-btn').filter({ visible: true }).click();
  await page.getByTestId('profile-my-work').click();
  await page.getByTestId('my-work-screen').waitFor({ state: 'visible' });
}

module.exports = { openOwnWork };
