import { test, expect } from "@playwright/test";
import { installWriteApi } from "./writeReliability.fixture.js";
import { openSettingsPage } from "./settingsNav.js";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const models = [
  { id: "test/model", name: "Test model", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { output_modalities: ["text"] }, supported_parameters: [] },
  { id: "test/model:batch", name: "Test model (batch)", pricing: { prompt: "0.0000005", completion: "0.000001" }, architecture: { output_modalities: ["text"] }, supported_parameters: [] },
];

test("hides batch models from the model list when disabled", async ({ page }) => {
  const fixture = await installWriteApi(page);
  const patches = [];
  let modelRequests = 0;
  await page.route("**/api/models", (route) => {
    modelRequests += 1;
    return route.fulfill({ json: { models } });
  });
  await page.route("**/api/settings", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const body = route.request().postDataJSON();
    patches.push(body);
    return route.fulfill({ json: { default_model: "test/model", ...body } });
  });

  await fixture.open();
  await page.locator('[data-tour="model-button"]').click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();

  await openSettingsPage(page, "Models");
  const modelsPage = page.getByRole("dialog", { name: "Models", exact: true });
  await expect(modelsPage).toContainText("Test model (batch)");

  const batchSwitch = modelsPage.getByRole("switch", { name: "Hide batch models" });
  await expect(batchSwitch).toBeVisible();
  await batchSwitch.click();
  await expect.poll(() => patches).toContainEqual({ hide_batch_models: true });
  await expect(modelsPage).toContainText("Test model");
  await expect(modelsPage).not.toContainText("Test model (batch)");

  await batchSwitch.click();
  await expect(modelsPage).toContainText("Test model (batch)");
  expect(modelRequests).toBe(1);
});

test("turns prompt caching off from the api settings", async ({ page }) => {
  const fixture = await installWriteApi(page);
  const patches = [];
  await page.route("**/api/models", (route) => route.fulfill({ json: { models } }));
  await page.route("**/api/settings", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const body = route.request().postDataJSON();
    patches.push(body);
    return route.fulfill({ json: { default_model: "test/model", ...body } });
  });

  await fixture.open();
  await page.locator('[data-tour="model-button"]').click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();

  const cachingSwitch = page.getByRole("switch", { name: "Disable prompt caching" });
  await expect(cachingSwitch).toBeVisible();
  await expect(cachingSwitch).not.toBeChecked();
  await cachingSwitch.click();
  await expect.poll(() => patches).toContainEqual({ disable_prompt_caching: true });
  await expect(cachingSwitch).toBeChecked();
});

test("routing switches exclude each other and the navigation bar stays local", async ({ page }) => {
  const fixture = await installWriteApi(page);
  const patches = [];
  await page.route("**/api/settings", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const patch = route.request().postDataJSON();
    patches.push(patch);
    return route.fulfill({ json: patch });
  });
  await fixture.open();
  await page.locator('[data-tour="model-button"]').click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();
  const turbo = page.getByRole("switch", { name: "Turbo" });
  const cheapest = page.getByRole("switch", { name: "Cheapest first" });
  await cheapest.click();
  await expect(cheapest).toBeChecked();
  await turbo.click();
  await expect(turbo).toBeChecked();
  await expect(cheapest).not.toBeChecked();
  await openSettingsPage(page, "Interface");
  await page.getByRole("switch", { name: "Navigation bar" }).click();
  const local = await page.evaluate(() => JSON.parse(localStorage.getItem("routerchat.appSettings")));
  expect(local).toMatchObject({ nitro_mode: true, cheapest_mode: false, show_prompt_navigation_rail: false });
  expect(patches).toEqual([{ cheapest_mode: true }, { nitro_mode: true }]);
});

test("shows model names without the maker prefix and the maker underneath", async ({ page }) => {
  const fixture = await installWriteApi(page);
  const glm = { id: "z-ai/glm-5.3", name: "Z.ai: GLM 5.3", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { output_modalities: ["text"] }, supported_parameters: [] };
  await page.route("**/api/models", (route) => route.fulfill({ json: { models: [...models, glm] } }));

  await fixture.open();
  await page.locator('[data-tour="model-button"]').click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();
  await openSettingsPage(page, "Models");

  const modelsPage = page.getByRole("dialog", { name: "Models", exact: true });
  await expect(modelsPage).toContainText("GLM 5.3");
  await expect(modelsPage).toContainText("Z.ai");
  await expect(modelsPage).not.toContainText("Z.ai: GLM 5.3");
  await expect(modelsPage).not.toContainText("z-ai/glm-5.3");
});

test("shows the cached input price next to each model", async ({ page }) => {
  const fixture = await installWriteApi(page);
  const cachedModels = [
    { ...models[0], pricing: { prompt: "0.000001", completion: "0.000002", input_cache_read: "0.0000001" } },
    { id: "test/uncached", name: "Uncached model", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { output_modalities: ["text"] }, supported_parameters: [] },
  ];
  await page.route("**/api/models", (route) => route.fulfill({ json: { models: cachedModels } }));

  await fixture.open();
  await page.locator('[data-tour="model-button"]').click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();
  await openSettingsPage(page, "Models");

  const modelsPage = page.getByRole("region", { name: "Model settings", exact: true });
  await expect(modelsPage.getByText("Cached read", { exact: true })).toBeVisible();
  const cachedRow = modelsPage.locator(".model-picker-row").filter({ hasText: "Test model" });
  await expect(cachedRow).toContainText("$0.10");
  const uncachedRow = modelsPage.locator(".model-picker-row").filter({ hasText: "Uncached model" });
  await expect(uncachedRow).not.toContainText("$0.10");
});
