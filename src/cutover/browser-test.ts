const syntheticLegacySource = JSON.stringify([
  { id: "browser-active", checked: false, title: "Browser active" },
  { id: "browser-complete", checked: true, title: "Browser complete" },
  { id: "browser-invalid", checked: "invalid", title: "Quarantined" },
]);

if (localStorage.getItem("items") === null) {
  localStorage.setItem("items", syntheticLegacySource);
}
void import("./index");
