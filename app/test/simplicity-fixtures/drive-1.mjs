// Driver fixture for simplicity.check.mjs (--drive): the page as loaded, and the page with its sheet
// open by a tap, the way the app's drivers reach sheets. setup() adds an init script, as the app's
// drivers add their recorder stand-ins.
export const context = { colorScheme: "light" };

export async function setup(ctx) {
  await ctx.addInitScript(() => {
    window.__driveSetup = true;
  });
}

export const views = [
  {
    name: "drive-closed",
    run: async (page, env) => {
      await page.goto(env.url("drive-1.html"));
    },
  },
  {
    name: "drive-sheet",
    run: async (page, env) => {
      await page.goto(env.url("drive-1.html"));
      await page.click(".open");
      await page.waitForSelector(".sheet:not([hidden])");
    },
  },
];
