import { describe, expect, it } from "vitest";
import { decodeHtmlEntities, formatResults, parseResults } from "../search.ts";

describe("decodeHtmlEntities", () => {
  it("decodes named entities", () => {
    expect(decodeHtmlEntities("&lt;div&gt;")).toBe("<div>");
    expect(decodeHtmlEntities("&amp;&quot;")).toBe('&"');
  });

  it("decodes numeric entities", () => {
    expect(decodeHtmlEntities("&#39;")).toBe("'");
    expect(decodeHtmlEntities("&#x27;")).toBe("'");
  });

  it("does not double-decode escaped entities", () => {
    // A page showing the literal text "&lt;" encodes it as "&amp;lt;"
    expect(decodeHtmlEntities("&amp;lt;")).toBe("&lt;");
    expect(decodeHtmlEntities("&amp;#39;")).toBe("&#39;");
  });

  it("leaves unknown and out-of-range entities alone", () => {
    expect(decodeHtmlEntities("&nosuchentity;")).toBe("&nosuchentity;");
    expect(decodeHtmlEntities("&#1114112;")).toBe("&#1114112;");
  });

  it("leaves plain text unchanged", () => {
    expect(decodeHtmlEntities("hello world")).toBe("hello world");
  });
});

describe("parseResults", () => {
  it("extracts result-link and result-snippet", () => {
    const html = `
      <a class="result-link" href="https://example.com">Example Title</a>
      <td class="result-snippet">A short description.</td>
      <a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftest.com">Test Title</a>
      <td class="result-snippet">Another snippet &#39;here&#39;.</td>
    `;

    const results = parseResults(html, 10);
    expect(results.length).toBe(2);

    expect(results[0]).toMatchObject({
      position: 1,
      title: "Example Title",
      link: "https://example.com",
      snippet: "A short description.",
    });

    expect(results[1]).toMatchObject({
      position: 2,
      title: "Test Title",
      link: "https://test.com",
      snippet: "Another snippet 'here'.",
    });
  });

  it("ignores self-closing tags inside captured text", () => {
    const html = `
      <a class="result-link" href="https://a.com">A<br/>B</a>
      <td class="result-snippet">one</td>
    `;
    const results = parseResults(html, 10);
    expect(results[0].title).toBe("AB");
  });

  it("respects maxResults", () => {
    const html = `
      <a class="result-link" href="https://a.com">A</a>
      <td class="result-snippet">one</td>
      <a class="result-link" href="https://b.com">B</a>
      <td class="result-snippet">two</td>
      <a class="result-link" href="https://c.com">C</a>
      <td class="result-snippet">three</td>
    `;

    const results = parseResults(html, 2);
    expect(results.length).toBe(2);
    expect(results[0].title).toBe("A");
    expect(results[1].title).toBe("B");
  });

  it("returns empty when nothing matches", () => {
    expect(parseResults("<html><body>Nothing here</body></html>", 10).length).toBe(0);
  });
});

describe("formatResults", () => {
  it("formats results as Markdown", () => {
    const results = [{ position: 1, title: "Foo", link: "https://foo.com", snippet: "bar" }];
    const text = formatResults(results);
    expect(text).toContain("1. Foo");
    expect(text).toContain("URL: https://foo.com");
    expect(text).toContain("Summary: bar");
  });

  it("returns no-results message for empty input", () => {
    expect(formatResults([])).toBe("No results found.");
  });
});
