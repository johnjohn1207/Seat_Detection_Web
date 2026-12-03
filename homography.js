/**
 * [新增功能 #4B] 四點 Homography（單應性矩陣）透視變換工具。
 *
 * 用途：將斜下角度固定攝影機的梯形像素座標 (x, y)，
 * 透過 4 個地板/桌面角點對應，還原為正上方 90 度俯視的 2D 平面圖座標 (x', y')。
 * 純數學實作（高斯消去法解 8x8 線性方程組），無任何外部套件依賴。
 */

/**
 * 計算從 srcPoints (4 個 [x, y]) 映射到 dstPoints (4 個 [u, v]) 的 3x3 Homography 矩陣（攤平為長度 9 陣列）。
 * @param {number[][]} srcPoints 鏡頭畫面四個角點（順時針：左上、右上、右下、左下）
 * @param {number[][]} dstPoints 平面圖目標四個角點（順時針：左上、右上、右下、左下）
 * @returns {number[] | null} 長度 9 的矩陣 [h0..h8]，若四點共線無解回傳 null
 */
export function computeHomography(srcPoints, dstPoints) {
  if (!Array.isArray(srcPoints) || !Array.isArray(dstPoints) || srcPoints.length !== 4 || dstPoints.length !== 4) {
    return null;
  }

  // 建立 8x9 增廣矩陣 A * h = b（令 h8 = 1）
  const M = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = srcPoints[i];
    const [u, v] = dstPoints[i];
    M.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    M.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  // 高斯消去法（含部分主元選取以確保數值穩定）
  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row += 1) {
      const val = Math.abs(M[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-10) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j += 1) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j += 1) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  const h = M.map((row) => row[n]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * 套用 Homography 矩陣將單一鏡頭座標 (x, y) 轉換為平面圖俯視座標。
 * @param {number[]} H 長度 9 的矩陣
 * @param {number} x
 * @param {number} y
 * @returns {{x: number, y: number} | null}
 */
export function applyHomography(H, x, y) {
  if (!Array.isArray(H) || H.length !== 9) return null;
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-8) return null;
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}
