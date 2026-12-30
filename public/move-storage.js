// 옛 주소(www)의 기기 저장값을 새 대표 주소에 건네는 파일 (그집얼마 세션584 · 부르는 쪽 = src/lib/moveStorageFromWww.ts).
// 새 주소의 창이 물을 때만 정해진 키만 그 주소로 보내고, 받았다는 답이 오면 로그인 키만 지운다(나머지는 되돌릴 때를 위해 남긴다).
// 기기 저장 키를 새로 만들어도 여기에 더하지 않는다 — 옛 주소에는 그 키가 생길 수 없다.
(function () {
  var NEW_ORIGIN = "https://xn--hg3bi2ac4o1ig57cnoa.com";
  var LOGIN_KEYS = ["authToken", "expertToken", "refreshToken", "userRole"];
  var KEYS = LOGIN_KEYS.concat([
    "mibunyang_fav",
    "mibunyang_fav_backup",
    "mibunyang_comp",
    "mibunyang_recent",
    "mibunyang_profile",
    "mibunyang_customWeights",
    "mibunyang_sort",
    "mibunyang_favRegions",
    "mibunyang_consults",
    "mibunyang_consent_marketing",
    "mibunyang_custom_presets",
  ]);

  window.addEventListener("message", function (event) {
    if (event.origin !== NEW_ORIGIN || event.source !== window.parent) return;
    var type = event.data && event.data.type;
    try {
      if (type === "move-storage:ask") {
        var values = {};
        KEYS.forEach(function (key) {
          var value = window.localStorage.getItem(key);
          if (value !== null) values[key] = value;
        });
        event.source.postMessage({ type: "move-storage:values", values: values }, NEW_ORIGIN);
      } else if (type === "move-storage:received") {
        LOGIN_KEYS.forEach(function (key) {
          window.localStorage.removeItem(key);
        });
        event.source.postMessage({ type: "move-storage:cleared" }, NEW_ORIGIN);
      }
    } catch (e) {
      /* 저장소를 못 쓰는 기기 — 답하지 않으면 부른 쪽이 5초 뒤 그만둔다 */
    }
  });
})();
