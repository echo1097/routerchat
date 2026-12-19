export async function openSettingsPage(page, name) {
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  await sections.waitFor();
  const menuToggle = page.getByRole("button", { name: "Open settings menu" });
  if (await menuToggle.isVisible()) await menuToggle.click();
  await sections.getByRole("button", { name, exact: true }).click();
}
