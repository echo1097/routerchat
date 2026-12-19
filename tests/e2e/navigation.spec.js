import { expect, test } from "@playwright/test";
import { installWriteApi } from "./writeReliability.fixture.js";

const chaptersPath = "**/api/stories/story-1/chapters";

async function pendingSave(page) {
  const api = await installWriteApi(page, { twoChapters: true });
  await api.open();
  const save = api.deferSave();
  await page.locator('.chapter-editor-shell[data-ready="true"]').waitFor();
  await page.getByRole("textbox", { name: "Chapter canvas" }).fill("Keep this draft");
  await page.getByRole("button", { name: "Second", exact: true }).click();
  await expect.poll(() => api.state.saveRequests.length).toBe(1);
  return { api, save };
}

test("chapter navigation waits for the draft before loading the next chapter", async ({ page }) => {
  const requests = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/chapters")) requests.push(request);
  });
  const { api, save } = await pendingSave(page);
  expect(requests).toHaveLength(0);
  await expect(page.getByRole("heading", { name: "Opening" })).toBeVisible();
  save.resolve();
  await expect(page.getByRole("heading", { name: "Second" })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(api.state.chapters[0].content).toBe("Keep this draft");
});

test("retrying navigation after a failed save keeps the draft", async ({ page }) => {
  const api = await installWriteApi(page, { twoChapters: true });
  await api.open();
  await page.route(chaptersPath + "/chapter-1/content", (route) => (
    route.fulfill({ status: 503, json: { detail: "Save unavailable" } })
  ), { times: 1 });
  await page.locator('.chapter-editor-shell[data-ready="true"]').waitFor();
  const editor = page.getByRole("textbox", { name: "Chapter canvas" });
  const second = page.getByRole("button", { name: "Second", exact: true });
  await editor.fill("Recover this text");
  await second.click();
  await expect(page.getByText("Save unavailable").first()).toBeVisible();
  await expect(editor).toContainText("Recover this text");

  await second.click();
  await expect(page.getByRole("heading", { name: "Second" })).toBeVisible();
  expect(api.state.chapters[0].content).toBe("Recover this text");
});

test("switching to chat during a save supersedes the pending chapter load", async ({ page }) => {
  const { api, save } = await pendingSave(page);
  const requests = [];
  await page.route(chaptersPath, (route) => {
    requests.push(route.request());
    return route.fallback();
  });
  await page.getByText("Chat", { exact: true }).first().click();
  save.resolve();
  await expect(page).toHaveURL(/\?mode=chat/);
  expect(requests).toHaveLength(0);
  expect(api.state.chapters[0].content).toBe("Keep this draft");
});

test("a delayed chapter response cannot replace a newer chat selection", async ({ page }) => {
  const api = await installWriteApi(page, { twoChapters: true });
  await api.open();
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  await page.route(chaptersPath, async (route) => {
    await paused;
    await route.fallback();
  });
  const started = page.waitForRequest(chaptersPath);
  await page.getByRole("button", { name: "Second", exact: true }).click();
  await started;
  await page.getByText("Chat", { exact: true }).first().click();
  await expect(page).toHaveURL(/\?mode=chat/);
  const finished = page.waitForResponse(chaptersPath);
  resume();
  await (await finished).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page).toHaveURL(/\?mode=chat/);
  await expect(page.getByRole("heading", { name: "Second" })).toHaveCount(0);
});
