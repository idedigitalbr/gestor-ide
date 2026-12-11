import { expect, test } from "bun:test";
import { htmlToPlainText } from "./html-text";

test("descrição HTML do CRM vira texto limpo na exibição", () => {
  expect(
    htmlToPlainText(
      "<p><strong>Projeto:</strong> Novo Site</p><p><strong>Cliente:</strong> Comercial</p>"
    )
  ).toBe("Projeto: Novo Site Cliente: Comercial");
  expect(htmlToPlainText("a &amp; b&nbsp;c<br>d")).toBe("a & b c d");
  expect(htmlToPlainText(null)).toBe("");
  expect(htmlToPlainText("texto puro")).toBe("texto puro");
});
