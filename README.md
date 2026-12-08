<img src="icons/icon128.png" alt="extension-icon" style="padding-top: 30px">

# "UI Tests Coverage" Google Chrome Extension

See which elements of a web page your UI tests interacted with, and how many tests used each of them.

![Badges with the number of tests on the demo page](docs/badges.png)

Every covered element gets a green badge in its top-right corner. The number is how many
**different tests** interacted with the element:

- **Solid green badge**: a single element (button, link, input, ...)
- **White badge with a green border**: a block (a container the tests searched inside)
- **Red `0` badge** (on demand): an interactive element no test touched

The page itself is not modified: links and buttons keep working, and refreshing is not needed to remove the marks.

## Install

1. Download `ui-tests-coverage-extension-<version>.zip` from the
   [latest release](https://github.com/JamalZeynalov/ui-tests-coverage-extension/releases/latest)
   and unzip it, or clone the repository:
    ```shell
    git clone git@github.com:JamalZeynalov/ui-tests-coverage-extension.git
    ```
2. Open [chrome://extensions/](chrome://extensions/) and enable **Developer mode**
3. Click **Load unpacked** and select the unzipped (or cloned) folder. The demo opens right away
4. Pin **UI Tests Coverage** to the toolbar
5. Optional: open the extension **Options** and set the **Test case link**
   (for Allure TestOps the base URL is enough, e.g. `https://allure.example.com`)

Upgrading from 1.x: the report you uploaded earlier and the Allure URL are moved over automatically.

## Get a report from your tests

If your UI tests use **pytest** with **Playwright** or **Selenium**, the [pytest-ui-coverage](https://github.com/JamalZeynalov/pytest-ui-coverage)
plugin writes the report for you. No changes in tests or Page Objects:

```shell
pip install pytest-ui-coverage
pytest --ui-coverage
```

It records every element the tests clicked, filled, read or checked (`expect(...)` in Playwright,
`WebElement`, `Select` and `ActionChains` in Selenium), whatever locator they used, and writes
`ui-coverage.json`. For local runs, `--ui-coverage-append` adds to the report instead of replacing it. Parallel runs with pytest-xdist
are merged into one file; `@allure.id` and `@allure.title` are picked up when present.

Other frameworks can produce the same JSON themselves: see [Report format](#report-format).

## Use it

1. Open the page you want to check
2. Click the extension icon (or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd>)
3. Choose the JSON report (once; it stays until you remove or replace it)
4. Click **Show coverage**

On the page:

- **Hover a badge**: tooltip with the number of tests and the locator; the element gets an outline
- **Click a badge**: side panel with the element's locators (with a copy button) and the list of tests,
  each linked to your test management system, with what each test did there: `click`, `fill`, `to_have_text`...
- **Details** in the bottom-left bar, or **Tests on this page** in the popup: every test of the page,
  how many elements each one used, and the locators that were **not found** on the page (stale locators)
- **Click a test's chip** in that panel: only the elements of that test stay highlighted
- **Untested** in the bottom bar (or **Mark untested** in the popup): red `0` badges on every visible
  link, button, input and other control that no test interacted with.
  Click one to get a suggested XPath for the missing test
- **Esc** closes the panel, **✕** in the bottom bar (or **Hide coverage** in the popup) removes the badges

Badges follow scrolling and resizing, and appear for elements rendered later (modals, lazy lists).
The toolbar icon shows the number of marked elements.

![Page panel with one test in focus](docs/page-panel.png)

### Untested elements

The popup and the page panel show how many interactive elements of the page are covered,
e.g. `Interactive: 7/15 covered (47%)`. An element counts as covered when a test used it,
something inside it (a `<span>` in a link) or something around it.
Blocks don't count: searching inside a container doesn't test its buttons.

![Red badges on untested elements](docs/untested.png)

The popup also lists all **covered pages** of the report with the number of tests for each; click one to open it.

<img src="docs/popup.png" alt="Popup" width="380">

## Try the demo

The demo is built into the extension, nothing to set up:

- It opens by itself right after you install the extension
- Later, open it with the **Demo** button in the popup

The demo page shows its coverage at once, with a bundled report: green badges on covered elements,
red `0` badges on untested ones (the whole **Pricing** block has no tests). Switch between
**All / Covered / Untested** in the demo banner, hover or click a badge, or open **Details** in the
bottom bar. One locator in the demo report intentionally points to an element that no longer exists,
so you can see how stale locators are reported.

Then open the **checkout page** from the demo banner: only a few of its controls are tested.

Your own report and settings are not touched by the demo.

## Report format

[pytest-ui-coverage](https://github.com/JamalZeynalov/pytest-ui-coverage) writes this format.
Any other tool can produce it too:

```json
{
  "https://example.com/orders/X": {
    "//button[@data-test='save']": [
      {
        "allure_id": 1234,
        "test_name": "Save an order",
        "action": "click",
        "is_block": false,
        "outer_xpath": null,
        "original_page_url": "https://example.com/orders/42"
      }
    ]
  }
}
```

- **Page key**: origin + path of the page, every number replaced with `X`, no trailing slash, no query or hash
- **Locator key**: an XPath of the element
- **One entry per interaction**: the badge counts unique tests (`allure_id`, or `test_name` when there is no ID)
- `action` (optional): what the test did with the element, shown in the side panel and the tooltip
- `is_block`: the element is a container the test searched inside
- `outer_xpath`: absolute XPath to find the element when the locator key is relative to a block
- `original_page_url`: the real URL the test visited; the **Covered pages** list opens it

If the page is not found by its exact URL, the extension matches it by path. So a report recorded on
a test environment also works on staging or localhost.

## Limitations

- Elements inside iframes and inside shadow DOM are not checked (XPath can't reach them)
- After a page reload, click **Show coverage** again

## Project structure

No build step: the folder is the extension.

```
manifest.json
src/
  background.js         toolbar icon counter
  content/overlay.js    badges, tooltip and side panel (injected only when you click "Show coverage")
  popup/                popup UI
  options/              settings page
  lib/coverage.js       report parsing and URL matching
  lib/storage.js        chrome.storage, migration from 1.x
  demo/                 built-in demo pages and their report
examples/               sample report
```

The extension needs no access to your sites in advance: it uses `activeTab`, so it only runs on the tab
where you clicked its icon.
