use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

static WAND_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);
static SKILL_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);
static SKILL_OVERLAY_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct SkillOverlayProp {
    pub style: String,
    pub color: (f32, f32, f32),
    pub size: f32,
    pub rope: bool,
    pub rod: bool,
    pub tether_color: (f32, f32, f32),
    pub sprite: Option<std::sync::Arc<(u32, u32, Vec<u8>)>>,
}

fn decode_base64_bytes(raw: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(raw.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in raw.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' | b' ' | b'\t' => continue,
            _ => return Err("自定义光标贴图 Base64 格式无效".to_string()),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

static SKILL_OVERLAY_PROP: OnceLock<Mutex<Option<SkillOverlayProp>>> = OnceLock::new();

fn skill_overlay_prop_lock() -> &'static Mutex<Option<SkillOverlayProp>> {
    SKILL_OVERLAY_PROP.get_or_init(|| Mutex::new(None))
}

fn parse_hex_color(raw: Option<&str>, fallback: (f32, f32, f32)) -> (f32, f32, f32) {
    let Some(s) = raw.map(str::trim) else {
        return fallback;
    };
    let hex = s.strip_prefix('#').unwrap_or(s);
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return fallback;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(255) as f32 / 255.0;
    let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(64) as f32 / 255.0;
    let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(64) as f32 / 255.0;
    (r, g, b)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeaserWandScreenState {
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub win_x: i32,
    pub win_y: i32,
    pub win_w: i32,
    pub win_h: i32,
    pub monitor_left: i32,
    pub monitor_top: i32,
    pub monitor_right: i32,
    pub monitor_bottom: i32,
    pub scale_factor: f64,
}

#[cfg(windows)]
mod win_wand_overlay {
    use super::{
        skill_overlay_prop_lock, SkillOverlayProp, SKILL_OVERLAY_ACTIVE, SKILL_OVERLAY_GEN,
        WAND_OVERLAY_ACTIVE,
    };
    use std::ptr;
    use std::sync::atomic::Ordering;
    use std::sync::Once;
    use std::thread;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateCursor, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW,
        GetCursorPos, PeekMessageW, RegisterClassExW, SetSystemCursor, ShowWindow,
        SystemParametersInfoW, TranslateMessage, UpdateLayeredWindow, OCR_APPSTARTING, OCR_HAND,
        OCR_IBEAM, OCR_NORMAL, PM_REMOVE, SPI_SETCURSORS, SW_SHOWNOACTIVATE, ULW_ALPHA,
        WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_EX_TRANSPARENT, WS_POPUP,
    };
    use std::sync::atomic::AtomicBool;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetConsoleCtrlHandler(
            handler_routine: Option<unsafe extern "system" fn(u32) -> BOOL>,
            add: BOOL,
        ) -> BOOL;
    }

    const OVL_W: usize = 320;
    const OVL_H: usize = 320;
    const HALF_W: f32 = (OVL_W as f32) * 0.5;
    const HALF_H: f32 = (OVL_H as f32) * 0.5;
    const NODE_COUNT: usize = 7;
    const SEG_LEN: f32 = 18.5;

    static REGISTER_CLASS: Once = Once::new();
    static REGISTER_CTRL_HANDLER: Once = Once::new();
    static SYSTEM_CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn console_ctrl_handler(_ctrl_type: u32) -> BOOL {
        restore_default_system_cursors();
        0 // Let default handler proceed after restoring cursors
    }

    pub fn hide_default_system_cursors() {
        if SYSTEM_CURSOR_HIDDEN.swap(true, Ordering::AcqRel) {
            return;
        }
        unsafe {
            REGISTER_CTRL_HANDLER.call_once(|| {
                SetConsoleCtrlHandler(Some(console_ctrl_handler), 1);
            });
            let hinst = GetModuleHandleW(ptr::null());
            // Deterministic 32x32 fully transparent cursor (AND = all 1s, XOR = all 0s)
            let and_mask = [0xFFu8; 128];
            let xor_mask = [0x00u8; 128];
            for cursor_id in [OCR_NORMAL, OCR_IBEAM, OCR_HAND, OCR_APPSTARTING] {
                let hcur = CreateCursor(
                    hinst,
                    0,
                    0,
                    32,
                    32,
                    and_mask.as_ptr() as *const _,
                    xor_mask.as_ptr() as *const _,
                );
                if !hcur.is_null() {
                    SetSystemCursor(hcur, cursor_id);
                }
            }
        }
    }

    pub fn restore_default_system_cursors() {
        if SYSTEM_CURSOR_HIDDEN.swap(false, Ordering::AcqRel) {
            unsafe {
                SystemParametersInfoW(SPI_SETCURSORS, 0, ptr::null_mut(), 0);
            }
        }
    }

    struct CursorRestoreGuard;
    impl Drop for CursorRestoreGuard {
        fn drop(&mut self) {
            restore_default_system_cursors();
        }
    }

    unsafe extern "system" fn wand_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn class_name_wide() -> Vec<u16> {
        "KuroCatTeaserWandOverlay\0".encode_utf16().collect()
    }

    #[derive(Clone, Copy)]
    struct Node {
        x: f32,
        y: f32,
        px: f32,
        py: f32,
    }

    struct Canvas {
        w: usize,
        h: usize,
        // Straight-alpha working buffer (f32 r,g,b,a in 0..1) -> converted to premul BGRA8
        buf: Vec<f32>,
    }

    impl Canvas {
        fn new(w: usize, h: usize) -> Self {
            Self {
                w,
                h,
                buf: vec![0.0; w * h * 4],
            }
        }

        fn clear(&mut self) {
            self.buf.fill(0.0);
        }

        #[inline]
        fn blend(&mut self, x: i32, y: i32, r: f32, g: f32, b: f32, a: f32) {
            if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 || a <= 0.001 {
                return;
            }
            let sa = a.clamp(0.0, 1.0);
            let idx = ((y as usize) * self.w + (x as usize)) * 4;
            let da = self.buf[idx + 3];
            let out_a = sa + da * (1.0 - sa);
            if out_a <= 1e-5 {
                return;
            }
            let inv = 1.0 - sa;
            self.buf[idx] = (r * sa + self.buf[idx] * da * inv) / out_a;
            self.buf[idx + 1] = (g * sa + self.buf[idx + 1] * da * inv) / out_a;
            self.buf[idx + 2] = (b * sa + self.buf[idx + 2] * da * inv) / out_a;
            self.buf[idx + 3] = out_a;
        }

        fn draw_capsule(
            &mut self,
            ax: f32,
            ay: f32,
            bx: f32,
            by: f32,
            radius: f32,
            base: (f32, f32, f32),
            hi: (f32, f32, f32),
            shade: (f32, f32, f32),
        ) {
            let pad = radius + 2.0;
            let x0 = (ax.min(bx) - pad).floor().max(0.0) as i32;
            let x1 = (ax.max(bx) + pad).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (ay.min(by) - pad).floor().max(0.0) as i32;
            let y1 = (ay.max(by) + pad).ceil().min((self.h - 1) as f32) as i32;

            let vx = bx - ax;
            let vy = by - ay;
            let len_sq = vx * vx + vy * vy;
            let len = len_sq.sqrt().max(1e-4);
            // Unit normal pointing roughly up-left for soft 3D top-left lighting
            let nx = -vy / len;
            let ny = vx / len;

            for y in y0..=y1 {
                let py = y as f32 + 0.5;
                for x in x0..=x1 {
                    let px = x as f32 + 0.5;
                    let wx = px - ax;
                    let wy = py - ay;
                    let t = if len_sq > 1e-4 {
                        (wx * vx + wy * vy) / len_sq
                    } else {
                        0.0
                    }
                    .clamp(0.0, 1.0);
                    let cx = ax + vx * t;
                    let cy = ay + vy * t;
                    let dx = px - cx;
                    let dy = py - cy;
                    let d = (dx * dx + dy * dy).sqrt();
                    let cov = (radius + 0.8 - d).clamp(0.0, 1.0);
                    if cov <= 0.001 {
                        continue;
                    }
                    // Soft 3D cylindrical lighting across radius
                    let signed_n = (dx * nx + dy * ny) / radius.max(1.0);
                    let lit = (-signed_n * 0.5 + 0.5).clamp(0.0, 1.0);
                    let (r, g, b) = if lit > 0.55 {
                        let k = ((lit - 0.55) / 0.45).clamp(0.0, 1.0);
                        (
                            base.0 + (hi.0 - base.0) * k,
                            base.1 + (hi.1 - base.1) * k,
                            base.2 + (hi.2 - base.2) * k,
                        )
                    } else {
                        let k = ((0.55 - lit) / 0.55).clamp(0.0, 1.0);
                        (
                            base.0 + (shade.0 - base.0) * k,
                            base.1 + (shade.1 - base.1) * k,
                            base.2 + (shade.2 - base.2) * k,
                        )
                    };
                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        /// Draws a smooth anti-aliased glowing disc with soft radial falloff (laser bloom, wings, eyes).
        fn draw_soft_disc(&mut self, cx: f32, cy: f32, radius: f32, r: f32, g: f32, b: f32, alpha: f32) {
            if radius <= 0.25 || alpha <= 0.001 {
                return;
            }
            let x0 = (cx - radius - 2.0).floor().max(0.0) as i32;
            let x1 = (cx + radius + 2.0).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (cy - radius - 2.0).floor().max(0.0) as i32;
            let y1 = (cy + radius + 2.0).ceil().min((self.h - 1) as f32) as i32;
            for y in y0..=y1 {
                let dy = (y as f32 + 0.5) - cy;
                for x in x0..=x1 {
                    let dx = (x as f32 + 0.5) - cx;
                    let dist = (dx * dx + dy * dy).sqrt();
                    if dist >= radius {
                        continue;
                    }
                    let t = 1.0 - dist / radius;
                    let cov = (t * t * (3.0 - 2.0 * t)) * alpha;
                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        /// Draws a bilinear-sampled rotated RGBA sprite onto the software overlay canvas.
        fn draw_rgba_sprite(
            &mut self,
            cx: f32,
            cy: f32,
            angle: f32,
            src_w: u32,
            src_h: u32,
            rgba: &[u8],
            scale: f32,
        ) {
            if src_w == 0 || src_h == 0 || rgba.len() < (src_w as usize * src_h as usize * 4) {
                return;
            }
            let sw = src_w as f32;
            let sh = src_h as f32;
            let hw = sw * 0.5 * scale;
            let hh = sh * 0.5 * scale;
            let rad = (hw * hw + hh * hh).sqrt() + 2.0;
            let x0 = (cx - rad).floor().max(0.0) as i32;
            let x1 = (cx + rad).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (cy - rad).floor().max(0.0) as i32;
            let y1 = (cy + rad).ceil().min((self.h - 1) as f32) as i32;
            let cos_a = (-angle).cos();
            let sin_a = (-angle).sin();
            let inv_scale = 1.0 / scale.max(0.05);

            for y in y0..=y1 {
                let dy = (y as f32 + 0.5) - cy;
                for x in x0..=x1 {
                    let dx = (x as f32 + 0.5) - cx;
                    let lx = (dx * cos_a - dy * sin_a) * inv_scale + sw * 0.5 - 0.5;
                    let ly = (dx * sin_a + dy * cos_a) * inv_scale + sh * 0.5 - 0.5;
                    if lx < -0.5 || ly < -0.5 || lx > sw - 0.5 || ly > sh - 0.5 {
                        continue;
                    }
                    let ix = lx.floor() as i32;
                    let iy = ly.floor() as i32;
                    let fx = (lx - ix as f32).clamp(0.0, 1.0);
                    let fy = (ly - iy as f32).clamp(0.0, 1.0);

                    let sample = |sx: i32, sy: i32| -> (f32, f32, f32, f32) {
                        let px = sx.clamp(0, src_w as i32 - 1) as usize;
                        let py = sy.clamp(0, src_h as i32 - 1) as usize;
                        let idx = (py * src_w as usize + px) * 4;
                        let a = rgba[idx + 3] as f32 / 255.0;
                        (
                            rgba[idx] as f32 / 255.0 * a,
                            rgba[idx + 1] as f32 / 255.0 * a,
                            rgba[idx + 2] as f32 / 255.0 * a,
                            a,
                        )
                    };
                    let p00 = sample(ix, iy);
                    let p10 = sample(ix + 1, iy);
                    let p01 = sample(ix, iy + 1);
                    let p11 = sample(ix + 1, iy + 1);
                    let w00 = (1.0 - fx) * (1.0 - fy);
                    let w10 = fx * (1.0 - fy);
                    let w01 = (1.0 - fx) * fy;
                    let w11 = fx * fy;
                    let a = p00.3 * w00 + p10.3 * w10 + p01.3 * w01 + p11.3 * w11;
                    if a <= 0.008 {
                        continue;
                    }
                    let r = ((p00.0 * w00 + p10.0 * w10 + p01.0 * w01 + p11.0 * w11) / a).clamp(0.0, 1.0);
                    let g = ((p00.1 * w00 + p10.1 * w10 + p01.1 * w01 + p11.1 * w11) / a).clamp(0.0, 1.0);
                    let b = ((p00.2 * w00 + p10.2 * w10 + p01.2 * w01 + p11.2 * w11) / a).clamp(0.0, 1.0);
                    self.blend(x, y, r, g, b, a);
                }
            }
        }

        /// Draws a soft 3D-lit sphere (for golden jingle bell, brass beads, fluffy cream tuft)
        fn draw_sphere(
            &mut self,
            cx: f32,
            cy: f32,
            radius: f32,
            base: (f32, f32, f32),
            hi: (f32, f32, f32),
            shade: (f32, f32, f32),
            spec_strength: f32,
        ) {
            let x0 = (cx - radius - 2.0).floor().max(0.0) as i32;
            let x1 = (cx + radius + 2.0).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (cy - radius - 2.0).floor().max(0.0) as i32;
            let y1 = (cy + radius + 2.0).ceil().min((self.h - 1) as f32) as i32;
            for y in y0..=y1 {
                let dy = (y as f32 + 0.5) - cy;
                for x in x0..=x1 {
                    let dx = (x as f32 + 0.5) - cx;
                    let d = (dx * dx + dy * dy).sqrt();
                    let cov = (radius + 0.75 - d).clamp(0.0, 1.0);
                    if cov <= 0.001 {
                        continue;
                    }
                    let nx = (dx / radius.max(1.0)).clamp(-1.0, 1.0);
                    let ny = (dy / radius.max(1.0)).clamp(-1.0, 1.0);
                    let nz = (1.0 - nx * nx - ny * ny).max(0.0).sqrt();
                    // Warm key light from upper-left-front
                    let ndl = (-0.42 * nx - 0.62 * ny + 0.66 * nz).clamp(-1.0, 1.0) * 0.5 + 0.5;
                    let mut r = shade.0 + (base.0 - shade.0) * (ndl * 1.15).clamp(0.0, 1.0);
                    let mut g = shade.1 + (base.1 - shade.1) * (ndl * 1.15).clamp(0.0, 1.0);
                    let mut b = shade.2 + (base.2 - shade.2) * (ndl * 1.15).clamp(0.0, 1.0);
                    // Specular highlight dot
                    let spec = (-0.38 * nx - 0.56 * ny + 0.74 * nz).max(0.0).powf(12.0) * spec_strength;
                    let rim = (1.0 - nz).powf(2.4) * 0.25;
                    let boost = (spec + rim).clamp(0.0, 1.0);
                    r = (r + (hi.0 - r) * boost).clamp(0.0, 1.0);
                    g = (g + (hi.1 - g) * boost).clamp(0.0, 1.0);
                    b = (b + (hi.2 - b) * boost).clamp(0.0, 1.0);
                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        /// Draws a layered iridescent pheasant feather (cream base -> primary -> accent -> luminous tip + barring + cream quill)
        fn draw_feather(
            &mut self,
            ox: f32,
            oy: f32,
            angle: f32,
            length: f32,
            max_width: f32,
            curve: f32,
            primary_col: (f32, f32, f32),
            accent_col: (f32, f32, f32),
            tip_col: (f32, f32, f32),
        ) {
            let cos_a = angle.cos();
            let sin_a = angle.sin();
            let pad = length + max_width + curve.abs() + 4.0;
            let x0 = (ox - pad).floor().max(0.0) as i32;
            let x1 = (ox + pad).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (oy - pad).floor().max(0.0) as i32;
            let y1 = (oy + pad).ceil().min((self.h - 1) as f32) as i32;
            let cream_base = (1.0, 0.969, 0.929); // #fff7ed

            for y in y0..=y1 {
                let py = y as f32 + 0.5 - oy;
                for x in x0..=x1 {
                    let px = x as f32 + 0.5 - ox;
                    // Transform into feather local coords: u along length (0..length), v across width
                    let u_px = px * cos_a + py * sin_a;
                    let v_raw = -px * sin_a + py * cos_a;
                    if u_px < -2.0 || u_px > length + 2.0 {
                        continue;
                    }
                    let u = (u_px / length).clamp(0.0, 1.0);
                    // Gentle organic feather curve along spine
                    let spine_v = curve * u * u;
                    let v = v_raw - spine_v;

                    // Lush tapered pheasant feather silhouette (narrow stem -> broad mid -> graceful rounded tip)
                    let swell = (u * std::f32::consts::PI).sin().powf(0.64);
                    let tip_full = 0.24 + 0.76 * (1.0 - (u - 0.58).max(0.0) * 0.52);
                    let half_w = (max_width * 0.5 * swell * tip_full).max(0.5);

                    // Subtle organic feather barb notch near u ~ 0.66
                    let notch = if v > 0.0 && (u - 0.66).abs() < 0.055 {
                        1.0 - 0.20 * (1.0 - (u - 0.66).abs() / 0.055)
                    } else {
                        1.0
                    };
                    let eff_hw = half_w * notch;

                    let edge_d = v.abs() - eff_hw;
                    let end_cov = ((u_px + 1.0).min(length + 1.0 - u_px)).clamp(0.0, 1.0);
                    let side_cov = (1.0 - edge_d).clamp(0.0, 1.0);
                    let cov = end_cov.min(side_cov);
                    if cov <= 0.001 {
                        continue;
                    }

                    // 4-stop iridescent feather gradient matching catWandController3d.ts buildFeatherTexture!
                    let (mut r, mut g, mut b) = if u < 0.24 {
                        let k = u / 0.24;
                        (
                            cream_base.0 + (primary_col.0 - cream_base.0) * k,
                            cream_base.1 + (primary_col.1 - cream_base.1) * k,
                            cream_base.2 + (primary_col.2 - cream_base.2) * k,
                        )
                    } else if u < 0.68 {
                        let k = (u - 0.24) / 0.44;
                        (
                            primary_col.0 + (accent_col.0 - primary_col.0) * k,
                            primary_col.1 + (accent_col.1 - primary_col.1) * k,
                            primary_col.2 + (accent_col.2 - primary_col.2) * k,
                        )
                    } else {
                        let k = (u - 0.68) / 0.32;
                        (
                            accent_col.0 + (tip_col.0 - accent_col.0) * k,
                            accent_col.1 + (tip_col.1 - accent_col.1) * k,
                            accent_col.2 + (tip_col.2 - accent_col.2) * k,
                        )
                    };

                    // Subtle dark pheasant barring bands across feather blade
                    if u > 0.16 && u < 0.84 {
                        let band = ((u * 5.2) * std::f32::consts::TAU).sin();
                        if band > 0.55 {
                            let bk = ((band - 0.55) / 0.45) * 0.20;
                            r *= 1.0 - bk;
                            g *= 1.0 - bk;
                            b *= 1.0 - bk;
                        }
                    }

                    // Cross-sectional soft 3D toon shading + warm rim lift
                    let v_norm = (v / eff_hw.max(1.0)).clamp(-1.0, 1.0);
                    if v_norm > 0.18 {
                        let sh = ((v_norm - 0.18) / 0.82) * 0.28;
                        r *= 1.0 - sh;
                        g *= 1.0 - sh;
                        b *= 1.0 - sh;
                    } else if v_norm < -0.18 {
                        let hl = ((-v_norm - 0.18) / 0.82) * 0.18;
                        r = (r + (1.0 - r) * hl).min(1.0);
                        g = (g + (1.0 - g) * hl).min(1.0);
                        b = (b + (1.0 - b) * hl).min(1.0);
                    }

                    // Crisp warm-cream central quill spine (#fff8e8)
                    if u > 0.04 && u < 0.90 && v.abs() < 1.25 {
                        let qk = (1.0 - v.abs() / 1.25) * 0.78;
                        r = r + (1.0 - r) * qk;
                        g = g + (0.973 - g) * qk;
                        b = b + (0.910 - b) * qk;
                    }

                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        fn write_premul_bgra(&self, dst: &mut [u8]) {
            for i in 0..(self.w * self.h) {
                let s = i * 4;
                let a = self.buf[s + 3].clamp(0.0, 1.0);
                let r = (self.buf[s] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let g = (self.buf[s + 1] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let b = (self.buf[s + 2] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let a8 = (a * 255.0).round().clamp(0.0, 255.0) as u8;
                dst[s] = b;
                dst[s + 1] = g;
                dst[s + 2] = r;
                dst[s + 3] = a8;
            }
        }
    }

    struct SkillOverlayActiveGuard(u64);
    impl Drop for SkillOverlayActiveGuard {
        fn drop(&mut self) {
            if SKILL_OVERLAY_GEN.load(Ordering::Acquire) == self.0 {
                SKILL_OVERLAY_ACTIVE.store(false, Ordering::Release);
            }
        }
    }

    pub fn spawn_skill_prop_thread(my_gen: u64) {
        thread::spawn(move || unsafe {
            let _active_guard = SkillOverlayActiveGuard(my_gen);
            if !SKILL_OVERLAY_ACTIVE.load(Ordering::Acquire)
                || SKILL_OVERLAY_GEN.load(Ordering::Acquire) != my_gen
                || WAND_OVERLAY_ACTIVE.load(Ordering::Acquire)
            {
                return;
            }
            let hinst = GetModuleHandleW(ptr::null());
            let cls_name = class_name_wide();
            REGISTER_CLASS.call_once(|| {
                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: 0,
                    lpfnWndProc: Some(wand_wnd_proc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: hinst,
                    hIcon: ptr::null_mut(),
                    hCursor: ptr::null_mut(),
                    hbrBackground: ptr::null_mut(),
                    lpszMenuName: ptr::null(),
                    lpszClassName: cls_name.as_ptr(),
                    hIconSm: ptr::null_mut(),
                };
                RegisterClassExW(&wc);
            });

            let ex_style = WS_EX_LAYERED
                | WS_EX_TRANSPARENT
                | WS_EX_TOPMOST
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;
            let hwnd = CreateWindowExW(
                ex_style,
                cls_name.as_ptr(),
                cls_name.as_ptr(),
                WS_POPUP,
                0,
                0,
                OVL_W as i32,
                OVL_H as i32,
                ptr::null_mut(),
                ptr::null_mut(),
                hinst,
                ptr::null_mut(),
            );
            if hwnd.is_null() {
                return;
            }
            let hdc_screen = GetDC(ptr::null_mut());
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = OVL_W as i32;
            bmi.bmiHeader.biHeight = -(OVL_H as i32);
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;
            let mut bits_ptr: *mut std::ffi::c_void = ptr::null_mut();
            let hbm = CreateDIBSection(
                hdc_mem,
                &bmi,
                DIB_RGB_COLORS,
                &mut bits_ptr,
                ptr::null_mut(),
                0,
            );
            if hbm.is_null() || bits_ptr.is_null() {
                if !hbm.is_null() {
                    DeleteObject(hbm);
                }
                DeleteDC(hdc_mem);
                ReleaseDC(ptr::null_mut(), hdc_screen);
                DestroyWindow(hwnd);
                return;
            }
            let old_obj = SelectObject(hdc_mem, hbm);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let mut last_hide_capture = crate::is_hide_from_capture_active();
            if last_hide_capture {
                crate::win_apply_hwnd_capture_exclusion(hwnd, true);
            }

            let mut pt = POINT { x: 400, y: 400 };
            let _ = GetCursorPos(&mut pt);
            let mut nodes = [Node {
                x: pt.x as f32,
                y: pt.y as f32,
                px: pt.x as f32,
                py: pt.y as f32,
            }; NODE_COUNT];
            let mut trail = [(pt.x as f32, pt.y as f32); 6];
            let mut canvas = Canvas::new(OVL_W, OVL_H);
            let mut last_tick = Instant::now();
            let mut anim_phase: f32 = 0.0;
            let mut msg = std::mem::zeroed();

            while SKILL_OVERLAY_ACTIVE.load(Ordering::Acquire)
                && SKILL_OVERLAY_GEN.load(Ordering::Acquire) == my_gen
                && !WAND_OVERLAY_ACTIVE.load(Ordering::Acquire)
            {
                let cur_hide_capture = crate::is_hide_from_capture_active();
                if cur_hide_capture != last_hide_capture {
                    last_hide_capture = cur_hide_capture;
                    crate::win_apply_hwnd_capture_exclusion(hwnd, cur_hide_capture);
                }
                while PeekMessageW(&mut msg, hwnd, 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let now = Instant::now();
                let dt = now.duration_since(last_tick).as_secs_f32().clamp(0.004, 0.033);
                last_tick = now;
                anim_phase = (anim_phase + dt * 9.0) % (std::f32::consts::TAU * 4.0);

                let _ = GetCursorPos(&mut pt);
                let cx = pt.x as f32;
                let cy = pt.y as f32;
                for i in (1..trail.len()).rev() {
                    trail[i] = trail[i - 1];
                }
                trail[0] = (cx, cy);

                let prop = skill_overlay_prop_lock()
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .unwrap_or(SkillOverlayProp {
                        style: "laser".to_string(),
                        color: (1.0, 0.18, 0.24),
                        size: 1.0,
                        rope: false,
                        rod: false,
                        tether_color: (0.96, 0.94, 0.88),
                        sprite: None,
                    });

                // Update Verlet rope for rope-based props
                nodes[0].x = cx;
                nodes[0].y = cy;
                nodes[0].px = cx;
                nodes[0].py = cy;
                let damping = 0.90_f32.powf(dt * 60.0);
                let grav = 860.0 * dt * dt;
                for i in 1..NODE_COUNT {
                    let vx = (nodes[i].x - nodes[i].px) * damping;
                    let vy = (nodes[i].y - nodes[i].py) * damping;
                    nodes[i].px = nodes[i].x;
                    nodes[i].py = nodes[i].y;
                    nodes[i].x += vx.clamp(-32.0, 32.0);
                    nodes[i].y += vy.clamp(-32.0, 32.0) + grav;
                }
                for _ in 0..4 {
                    nodes[0].x = cx;
                    nodes[0].y = cy;
                    for i in 0..(NODE_COUNT - 1) {
                        let dx = nodes[i + 1].x - nodes[i].x;
                        let dy = nodes[i + 1].y - nodes[i].y;
                        let dist = (dx * dx + dy * dy).sqrt().max(1e-4);
                        let diff = (dist - 14.0) / dist * 0.85;
                        if i == 0 {
                            nodes[1].x -= dx * diff;
                            nodes[1].y -= dy * diff;
                        } else {
                            nodes[i].x += dx * diff * 0.5;
                            nodes[i].y += dy * diff * 0.5;
                            nodes[i + 1].x -= dx * diff * 0.5;
                            nodes[i + 1].y -= dy * diff * 0.5;
                        }
                    }
                    for i in 1..NODE_COUNT {
                        let rx = (nodes[i].x - cx).clamp(-(HALF_W - 44.0), HALF_W - 44.0);
                        let ry = (nodes[i].y - cy).clamp(-(HALF_H - 44.0), HALF_H - 44.0);
                        nodes[i].x = cx + rx;
                        nodes[i].y = cy + ry;
                    }
                }

                canvas.clear();
                let (cr, cg, cb) = prop.color;
                let sc = prop.size.clamp(0.5, 2.0);
                let hi = (
                    (cr + 0.45).min(1.0),
                    (cg + 0.45).min(1.0),
                    (cb + 0.45).min(1.0),
                );
                let lo = (cr * 0.55, cg * 0.55, cb * 0.55);

                if prop.rod {
                    let stick_tip_x = HALF_W + 1.0;
                    let stick_tip_y = HALF_H - 3.0;
                    let stick_mid_x = HALF_W + 17.0;
                    let stick_mid_y = HALF_H + 18.0;
                    let stick_end_x = HALF_W + 32.0;
                    let stick_end_y = HALF_H + 39.0;
                    canvas.draw_capsule(
                        stick_tip_x, stick_tip_y, stick_mid_x, stick_mid_y, 2.8,
                        (0.851, 0.659, 0.463), (1.0, 0.961, 0.863), (0.580, 0.400, 0.220),
                    );
                    canvas.draw_capsule(
                        stick_mid_x, stick_mid_y, stick_end_x, stick_end_y, 4.4,
                        (0.486, 0.302, 0.169), (0.996, 0.843, 0.667), (0.280, 0.155, 0.080),
                    );
                    canvas.draw_sphere(
                        stick_tip_x, stick_tip_y, 3.6,
                        (0.980, 0.800, 0.082), (0.996, 0.976, 0.765), (0.680, 0.470, 0.030), 0.90,
                    );
                }

                match prop.style.as_str() {
                    "custom" => {
                        let (tr, tg, tb) = prop.tether_color;
                        let thi = ((tr + 0.35).min(1.0), (tg + 0.35).min(1.0), (tb + 0.35).min(1.0));
                        let tlo = (tr * 0.62, tg * 0.62, tb * 0.62);
                        if prop.rope {
                            for i in 0..(NODE_COUNT - 1) {
                                let x0 = HALF_W + (nodes[i].x - cx);
                                let y0 = HALF_H + (nodes[i].y - cy);
                                let x1 = HALF_W + (nodes[i + 1].x - cx);
                                let y1 = HALF_H + (nodes[i + 1].y - cy);
                                canvas.draw_capsule(x0, y0, x1, y1, 1.65, (tr, tg, tb), thi, tlo);
                            }
                        }
                        let (tip_x, tip_y, ang) = if prop.rope {
                            let tx = HALF_W + (nodes[NODE_COUNT - 1].x - cx);
                            let ty = HALF_H + (nodes[NODE_COUNT - 1].y - cy);
                            let px = HALF_W + (nodes[NODE_COUNT - 2].x - cx);
                            let py = HALF_H + (nodes[NODE_COUNT - 2].y - cy);
                            let a = ((ty - py).atan2(tx - px) - std::f32::consts::FRAC_PI_2).clamp(-0.95, 0.95);
                            (tx, ty, a * 0.65)
                        } else {
                            (HALF_W, HALF_H, 0.0)
                        };
                        if let Some(ref sprite) = prop.sprite {
                            let (sw, sh, ref rgba) = **sprite;
                            canvas.draw_rgba_sprite(tip_x, tip_y, ang, sw, sh, rgba, sc);
                        } else {
                            canvas.draw_soft_disc(tip_x, tip_y, 12.0 * sc, cr, cg, cb, 0.85);
                        }
                    }
                    "laser" => {
                        let pulse = 1.0 + 0.14 * anim_phase.sin();
                        // Motion trail dots
                        for (idx, &(tx, ty)) in trail.iter().enumerate().skip(1) {
                            let lx = HALF_W + (tx - cx).clamp(-(HALF_W - 20.0), HALF_W - 20.0);
                            let ly = HALF_H + (ty - cy).clamp(-(HALF_H - 20.0), HALF_H - 20.0);
                            let frac = 1.0 - (idx as f32 / trail.len() as f32);
                            canvas.draw_soft_disc(lx, ly, (7.5 * sc * frac).max(2.0), cr, cg, cb, 0.32 * frac);
                        }
                        // Outer crimson bloom + vivid core + hot white center
                        canvas.draw_soft_disc(HALF_W, HALF_H, 24.0 * sc * pulse, cr, cg, cb, 0.36);
                        canvas.draw_soft_disc(HALF_W, HALF_H, 12.0 * sc * pulse, cr, cg, cb, 0.78);
                        canvas.draw_soft_disc(HALF_W, HALF_H, 5.2 * sc, 1.0, 0.96, 0.96, 0.98);
                    }
                    "butterfly" => {
                        let flap = 0.45 + 0.55 * anim_phase.sin().abs();
                        let bob_y = (anim_phase * 0.5).sin() * 5.0 * sc;
                        let bx = HALF_W + 18.0 * sc;
                        let by = HALF_H - 12.0 * sc + bob_y;
                        canvas.draw_soft_disc(bx - 11.0 * sc * flap, by - 5.0 * sc, 11.0 * sc, cr, cg, cb, 0.88);
                        canvas.draw_soft_disc(bx + 11.0 * sc * flap, by - 5.0 * sc, 11.0 * sc, cr, cg, cb, 0.88);
                        canvas.draw_soft_disc(bx - 8.0 * sc * flap, by + 6.0 * sc, 7.5 * sc, hi.0, hi.1, hi.2, 0.84);
                        canvas.draw_soft_disc(bx + 8.0 * sc * flap, by + 6.0 * sc, 7.5 * sc, hi.0, hi.1, hi.2, 0.84);
                        canvas.draw_capsule(bx, by - 8.0 * sc, bx, by + 8.0 * sc, 2.2 * sc, (0.18, 0.14, 0.16), (0.3, 0.25, 0.28), (0.08, 0.06, 0.08));
                    }
                    "yarn" => {
                        if prop.rope {
                            for i in 0..(NODE_COUNT - 1) {
                                let x0 = HALF_W + (nodes[i].x - cx);
                                let y0 = HALF_H + (nodes[i].y - cy);
                                let x1 = HALF_W + (nodes[i + 1].x - cx);
                                let y1 = HALF_H + (nodes[i + 1].y - cy);
                                canvas.draw_capsule(x0, y0, x1, y1, 2.0 * sc, (cr, cg, cb), hi, lo);
                            }
                        }
                        let tip_x = if prop.rope { HALF_W + (nodes[NODE_COUNT - 1].x - cx) } else { HALF_W };
                        let tip_y = if prop.rope { HALF_H + (nodes[NODE_COUNT - 1].y - cy) } else { HALF_H };
                        canvas.draw_sphere(tip_x, tip_y, 14.0 * sc, (cr, cg, cb), hi, lo, 0.45);
                        canvas.draw_capsule(tip_x - 8.0 * sc, tip_y - 4.0 * sc, tip_x + 8.0 * sc, tip_y + 4.0 * sc, 1.5 * sc, hi, (1.0, 1.0, 1.0), lo);
                        canvas.draw_capsule(tip_x - 6.0 * sc, tip_y + 6.0 * sc, tip_x + 7.0 * sc, tip_y - 5.0 * sc, 1.5 * sc, lo, hi, lo);
                    }
                    "fish" => {
                        if prop.rope {
                            for i in 0..(NODE_COUNT - 1) {
                                let x0 = HALF_W + (nodes[i].x - cx);
                                let y0 = HALF_H + (nodes[i].y - cy);
                                let x1 = HALF_W + (nodes[i + 1].x - cx);
                                let y1 = HALF_H + (nodes[i + 1].y - cy);
                                canvas.draw_capsule(x0, y0, x1, y1, 1.4, (0.95, 0.92, 0.85), (1.0, 1.0, 1.0), (0.7, 0.65, 0.58));
                            }
                        }
                        let fx = if prop.rope { HALF_W + (nodes[NODE_COUNT - 1].x - cx) } else { HALF_W };
                        let fy = if prop.rope { HALF_H + (nodes[NODE_COUNT - 1].y - cy) } else { HALF_H };
                        let wag = anim_phase.sin() * 4.5 * sc;
                        canvas.draw_capsule(fx - 12.0 * sc, fy, fx + 10.0 * sc, fy, 8.5 * sc, (cr, cg, cb), hi, lo);
                        canvas.draw_capsule(fx + 10.0 * sc, fy, fx + 19.0 * sc, fy - 7.0 * sc + wag, 4.0 * sc, hi, (1.0, 1.0, 1.0), lo);
                        canvas.draw_capsule(fx + 10.0 * sc, fy, fx + 19.0 * sc, fy + 7.0 * sc + wag, 4.0 * sc, hi, (1.0, 1.0, 1.0), lo);
                        canvas.draw_soft_disc(fx - 7.0 * sc, fy - 2.0 * sc, 2.3 * sc, 0.08, 0.08, 0.1, 0.95);
                    }
                    _ => {
                        // "feather" default colorful dangling feather tassel
                        if prop.rope {
                            for i in 0..(NODE_COUNT - 1) {
                                let x0 = HALF_W + (nodes[i].x - cx);
                                let y0 = HALF_H + (nodes[i].y - cy);
                                let x1 = HALF_W + (nodes[i + 1].x - cx);
                                let y1 = HALF_H + (nodes[i + 1].y - cy);
                                canvas.draw_capsule(x0, y0, x1, y1, 1.5, (0.96, 0.94, 0.88), (1.0, 1.0, 1.0), (0.75, 0.70, 0.62));
                            }
                        }
                        let (tip_x, tip_y, ux, uy) = if prop.rope {
                            let tx = HALF_W + (nodes[NODE_COUNT - 1].x - cx);
                            let ty = HALF_H + (nodes[NODE_COUNT - 1].y - cy);
                            let px = HALF_W + (nodes[NODE_COUNT - 2].x - cx);
                            let py = HALF_H + (nodes[NODE_COUNT - 2].y - cy);
                            let dx = tx - px;
                            let dy = ty - py;
                            let len = (dx * dx + dy * dy).sqrt().max(1e-4);
                            (tx, ty, dx / len, dy / len)
                        } else {
                            (HALF_W, HALF_H, 0.0, 1.0)
                        };
                        canvas.draw_capsule(tip_x, tip_y, tip_x + ux * 28.0 * sc, tip_y + uy * 28.0 * sc, 7.5 * sc, (cr, cg, cb), hi, lo);
                        canvas.draw_sphere(tip_x, tip_y, 5.5 * sc, (0.98, 0.82, 0.12), (1.0, 0.98, 0.88), (0.70, 0.48, 0.05), 0.9);
                    }
                }

                let dst_slice = std::slice::from_raw_parts_mut(bits_ptr as *mut u8, OVL_W * OVL_H * 4);
                canvas.write_premul_bgra(dst_slice);
                let win_pos = POINT {
                    x: pt.x - (OVL_W as i32) / 2,
                    y: pt.y - (OVL_H as i32) / 2,
                };
                let win_size = SIZE {
                    cx: OVL_W as i32,
                    cy: OVL_H as i32,
                };
                let src_pt = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                UpdateLayeredWindow(
                    hwnd,
                    hdc_screen,
                    &win_pos,
                    &win_size,
                    hdc_mem,
                    &src_pt,
                    0,
                    &blend,
                    ULW_ALPHA,
                );
                thread::sleep(Duration::from_millis(16));
            }

            SelectObject(hdc_mem, old_obj);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(ptr::null_mut(), hdc_screen);
            DestroyWindow(hwnd);
        });
    }

    pub fn spawn_overlay_thread() {
        thread::spawn(|| unsafe {
            let _cursor_guard = CursorRestoreGuard;
            hide_default_system_cursors();
            let hinst = GetModuleHandleW(ptr::null());
            let cls_name = class_name_wide();
            REGISTER_CLASS.call_once(|| {
                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: 0,
                    lpfnWndProc: Some(wand_wnd_proc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: hinst,
                    hIcon: ptr::null_mut(),
                    hCursor: ptr::null_mut(),
                    hbrBackground: ptr::null_mut(),
                    lpszMenuName: ptr::null(),
                    lpszClassName: cls_name.as_ptr(),
                    hIconSm: ptr::null_mut(),
                };
                RegisterClassExW(&wc);
            });

            let ex_style = WS_EX_LAYERED
                | WS_EX_TRANSPARENT
                | WS_EX_TOPMOST
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;
            let hwnd = CreateWindowExW(
                ex_style,
                cls_name.as_ptr(),
                cls_name.as_ptr(),
                WS_POPUP,
                0,
                0,
                OVL_W as i32,
                OVL_H as i32,
                ptr::null_mut(),
                ptr::null_mut(),
                hinst,
                ptr::null_mut(),
            );
            if hwnd.is_null() {
                return;
            }

            let hdc_screen = GetDC(ptr::null_mut());
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = OVL_W as i32;
            bmi.bmiHeader.biHeight = -(OVL_H as i32); // top-down DIB
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;

            let mut bits_ptr: *mut core::ffi::c_void = ptr::null_mut();
            let hbm = CreateDIBSection(
                hdc_mem,
                &bmi,
                DIB_RGB_COLORS,
                &mut bits_ptr,
                ptr::null_mut(),
                0,
            );
            if hbm.is_null() || bits_ptr.is_null() {
                if !hbm.is_null() {
                    DeleteObject(hbm);
                }
                DeleteDC(hdc_mem);
                ReleaseDC(ptr::null_mut(), hdc_screen);
                DestroyWindow(hwnd);
                return;
            }
            let old_obj = SelectObject(hdc_mem, hbm);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let mut last_hide_capture = crate::is_hide_from_capture_active();
            if last_hide_capture {
                crate::win_apply_hwnd_capture_exclusion(hwnd, true);
            }

            let mut pt = POINT { x: 400, y: 400 };
            let _ = GetCursorPos(&mut pt);
            let mut nodes = [Node {
                x: pt.x as f32,
                y: pt.y as f32,
                px: pt.x as f32,
                py: pt.y as f32,
            }; NODE_COUNT];
            for i in 1..NODE_COUNT {
                let fx = pt.x as f32 - (i as f32) * SEG_LEN * 0.82;
                let fy = pt.y as f32 + (i as f32) * SEG_LEN * 0.45;
                nodes[i] = Node {
                    x: fx,
                    y: fy,
                    px: fx,
                    py: fy,
                };
            }

            let mut canvas = Canvas::new(OVL_W, OVL_H);
            let mut last_tick = Instant::now();
            let mut msg = std::mem::zeroed();

            while WAND_OVERLAY_ACTIVE.load(Ordering::Acquire) {
                let cur_hide_capture = crate::is_hide_from_capture_active();
                if cur_hide_capture != last_hide_capture {
                    last_hide_capture = cur_hide_capture;
                    crate::win_apply_hwnd_capture_exclusion(hwnd, cur_hide_capture);
                }
                while PeekMessageW(&mut msg, hwnd, 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                let now = Instant::now();
                let dt = now.duration_since(last_tick).as_secs_f32().clamp(0.004, 0.033);
                last_tick = now;

                let _ = GetCursorPos(&mut pt);
                let cx = pt.x as f32;
                let cy = pt.y as f32;

                // 1) Pin node 0 to the wand stick tip (right at the mouse cursor)
                nodes[0].x = cx;
                nodes[0].y = cy;
                nodes[0].px = cx;
                nodes[0].py = cy;

                // 2) Verlet integration with gravity, gentle leftward arch bias, and silky air drag
                let damping = 0.915_f32.powf(dt * 60.0);
                let grav = 980.0 * dt * dt;
                for i in 1..NODE_COUNT {
                    let vx = (nodes[i].x - nodes[i].px) * damping;
                    let vy = (nodes[i].y - nodes[i].py) * damping;
                    nodes[i].px = nodes[i].x;
                    nodes[i].py = nodes[i].y;
                    // Subtle elastic curve bias so cord arches gracefully like the reference
                    let arch_x = if i <= 2 { -180.0 * dt * dt } else { -60.0 * dt * dt };
                    nodes[i].x += vx.clamp(-36.0, 36.0) + arch_x;
                    nodes[i].y += vy.clamp(-36.0, 36.0) + grav;
                }

                // 3) Elastic spring-distance relaxation (5 iterations)
                for _ in 0..5 {
                    nodes[0].x = cx;
                    nodes[0].y = cy;
                    for i in 0..(NODE_COUNT - 1) {
                        let dx = nodes[i + 1].x - nodes[i].x;
                        let dy = nodes[i + 1].y - nodes[i].y;
                        let dist = (dx * dx + dy * dy).sqrt().max(1e-4);
                        // Slight elastic stretchiness (0.86 stiffness) so hard flicks feel springy!
                        let diff = (dist - SEG_LEN) / dist * 0.86;
                        if i == 0 {
                            nodes[1].x -= dx * diff;
                            nodes[1].y -= dy * diff;
                        } else {
                            nodes[i].x += dx * diff * 0.5;
                            nodes[i].y += dy * diff * 0.5;
                            nodes[i + 1].x -= dx * diff * 0.5;
                            nodes[i + 1].y -= dy * diff * 0.5;
                        }
                    }
                    // Keep all nodes cleanly inside the 320x320 overlay bounds (leave room for large feathers)
                    for i in 1..NODE_COUNT {
                        let rx = (nodes[i].x - cx).clamp(-(HALF_W - 62.0), HALF_W - 62.0);
                        let ry = (nodes[i].y - cy).clamp(-(HALF_H - 62.0), HALF_H - 62.0);
                        nodes[i].x = cx + rx;
                        nodes[i].y = cy + ry;
                    }
                }

                // 4) Render bamboo-rod + ivory-cord + golden-bell + 5 iridescent pheasant feathers
                //    (imitating CatWand-DevPack's look inside our native Win32 320x320 Verlet overlay!)
                canvas.clear();

                // Warm bamboo shaft + walnut handle grip + cream wrap collar + golden brass pommel & tip bead
                let stick_tip_x = HALF_W + 1.0;
                let stick_tip_y = HALF_H - 4.0;
                let stick_mid_x = HALF_W + 18.0;
                let stick_mid_y = HALF_H + 19.0;
                let stick_end_x = HALF_W + 34.0;
                let stick_end_y = HALF_H + 41.0;

                // Flexible warm bamboo rod (#d9a876 with #fff5dc rim)
                canvas.draw_capsule(
                    stick_tip_x,
                    stick_tip_y,
                    stick_mid_x,
                    stick_mid_y,
                    3.2,
                    (0.851, 0.659, 0.463),
                    (1.0, 0.961, 0.863),
                    (0.580, 0.400, 0.220),
                );
                // Tactile walnut wood grip handle (#7c4d2b with #fed7aa rim)
                canvas.draw_capsule(
                    stick_mid_x,
                    stick_mid_y,
                    stick_end_x,
                    stick_end_y,
                    5.0,
                    (0.486, 0.302, 0.169),
                    (0.996, 0.843, 0.667),
                    (0.280, 0.155, 0.080),
                );
                // Cream handle wrap collar (#fef3c7)
                canvas.draw_capsule(
                    stick_mid_x - 1.2,
                    stick_mid_y - 1.6,
                    stick_mid_x + 2.8,
                    stick_mid_y + 3.6,
                    5.3,
                    (0.996, 0.953, 0.780),
                    (1.0, 1.0, 1.0),
                    (0.760, 0.680, 0.500),
                );
                // Golden brass pommel bead at bottom of grip (#f59e0b)
                canvas.draw_sphere(
                    stick_end_x,
                    stick_end_y,
                    5.2,
                    (0.961, 0.620, 0.043),
                    (0.996, 0.976, 0.765),
                    (0.620, 0.350, 0.020),
                    0.85,
                );
                // Golden brass rod tip bead (#facc15)
                canvas.draw_sphere(
                    stick_tip_x,
                    stick_tip_y,
                    4.1,
                    (0.980, 0.800, 0.082),
                    (0.996, 0.976, 0.765),
                    (0.680, 0.470, 0.030),
                    0.90,
                );

                // Bright ivory silky elastic cord (#fff7e6 with subtle warm outline for light/dark desktop legibility)
                let mut local_pts = [(0.0_f32, 0.0_f32); NODE_COUNT];
                for i in 0..NODE_COUNT {
                    local_pts[i] = (nodes[i].x - cx + HALF_W, nodes[i].y - cy + HALF_H);
                }
                for i in 0..(NODE_COUNT - 1) {
                    let (ax, ay) = local_pts[i];
                    let (bx, by) = local_pts[i + 1];
                    // Soft warm shadow casing so ivory cord pops cleanly on white wallpapers too
                    canvas.draw_capsule(
                        ax,
                        ay,
                        bx,
                        by,
                        2.6,
                        (0.62, 0.53, 0.42),
                        (0.72, 0.64, 0.52),
                        (0.45, 0.38, 0.29),
                    );
                    // Luminous ivory silky core (#fff7e6)
                    canvas.draw_capsule(
                        ax,
                        ay,
                        bx,
                        by,
                        1.75,
                        (1.0, 0.969, 0.902),
                        (1.0, 1.0, 1.0),
                        (0.88, 0.82, 0.71),
                    );
                }

                // 5 layered iridescent pheasant feathers fanning out from the golden bell & cream tuft!
                let (prev_x, prev_y) = local_pts[NODE_COUNT - 2];
                let (tip_x, tip_y) = local_pts[NODE_COUNT - 1];
                let base_ang = (tip_y - prev_y).atan2(tip_x - prev_x);
                let dir_x = base_ang.cos();
                let dir_y = base_ang.sin();
                // Shift feather origin just past the golden bell
                let tuft_x = tip_x + dir_x * 9.5;
                let tuft_y = tip_y + dir_y * 9.5;

                // Outer-left amber -> cyan -> ice-cyan feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang - 0.48,
                    48.0,
                    17.5,
                    -6.0,
                    (0.961, 0.620, 0.043), // #f59e0b
                    (0.133, 0.827, 0.933), // #22d3ee
                    (0.812, 0.980, 0.996), // #cffafe
                );
                // Outer-right amber -> violet -> lavender feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang + 0.48,
                    48.0,
                    17.5,
                    6.0,
                    (0.961, 0.620, 0.043), // #f59e0b
                    (0.659, 0.333, 0.969), // #a855f7
                    (0.961, 0.816, 0.996), // #f5d0fe
                );
                // Inner-left sunny yellow -> sky blue feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang - 0.23,
                    39.0,
                    14.5,
                    -3.2,
                    (0.992, 0.878, 0.278), // #fde047
                    (0.220, 0.741, 0.973), // #38bdf8
                    (0.878, 0.949, 0.996), // #e0f2fe
                );
                // Inner-right sunny yellow -> coral pink feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang + 0.23,
                    39.0,
                    14.5,
                    3.2,
                    (0.992, 0.878, 0.278), // #fde047
                    (0.984, 0.443, 0.522), // #fb7185
                    (1.0, 0.945, 0.949),   // #fff1f2
                );
                // Center hero pheasant feather: warm orange -> crimson rose -> bright lemon tip
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang,
                    55.0,
                    22.0,
                    3.5,
                    (0.984, 0.573, 0.235), // #fb923c
                    (0.957, 0.247, 0.369), // #f43f5e
                    (0.996, 0.941, 0.541), // #fef08a
                );

                // Fluffy cream feather tuft collar (#fffbeb)
                canvas.draw_sphere(
                    tuft_x,
                    tuft_y,
                    7.2,
                    (1.0, 0.984, 0.922),
                    (1.0, 1.0, 1.0),
                    (0.82, 0.76, 0.65),
                    0.22,
                );

                // Golden jingle bell (#facc15 sphere + dark #451a03 sound slit + top brass loop)
                let bell_x = tip_x + dir_x * 2.5;
                let bell_y = tip_y + dir_y * 2.5;
                canvas.draw_sphere(
                    bell_x,
                    bell_y,
                    6.8,
                    (0.980, 0.800, 0.082),
                    (0.996, 0.988, 0.910),
                    (0.710, 0.460, 0.025),
                    0.95,
                );
                // Dark brown bell slit perpendicular to cord
                let perp_x = -dir_y;
                let perp_y = dir_x;
                let slit_cx = bell_x + dir_x * 2.6;
                let slit_cy = bell_y + dir_y * 2.6;
                canvas.draw_capsule(
                    slit_cx - perp_x * 4.4,
                    slit_cy - perp_y * 4.4,
                    slit_cx + perp_x * 4.4,
                    slit_cy + perp_y * 4.4,
                    1.2,
                    (0.271, 0.102, 0.012),
                    (0.350, 0.160, 0.040),
                    (0.180, 0.060, 0.008),
                );

                let dst_slice = std::slice::from_raw_parts_mut(bits_ptr as *mut u8, OVL_W * OVL_H * 4);
                canvas.write_premul_bgra(dst_slice);

                let win_pos = POINT {
                    x: pt.x - (OVL_W as i32) / 2,
                    y: pt.y - (OVL_H as i32) / 2,
                };
                let win_size = SIZE {
                    cx: OVL_W as i32,
                    cy: OVL_H as i32,
                };
                let src_pt = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                UpdateLayeredWindow(
                    hwnd,
                    hdc_screen,
                    &win_pos,
                    &win_size,
                    hdc_mem,
                    &src_pt,
                    0,
                    &blend,
                    ULW_ALPHA,
                );

                thread::sleep(Duration::from_millis(16));
            }

            SelectObject(hdc_mem, old_obj);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(ptr::null_mut(), hdc_screen);
            DestroyWindow(hwnd);
        });
    }
}

pub fn set_system_wand_cursor(active: bool) {
    if active {
        clear_skill_overlay_prop();
        if !WAND_OVERLAY_ACTIVE.swap(true, Ordering::AcqRel) {
            #[cfg(windows)]
            win_wand_overlay::spawn_overlay_thread();
        }
    } else {
        WAND_OVERLAY_ACTIVE.store(false, Ordering::Release);
        #[cfg(windows)]
        win_wand_overlay::restore_default_system_cursors();
    }
}

pub fn set_skill_overlay_prop(
    style: &str,
    color_hex: Option<&str>,
    size: Option<f32>,
    physics: Option<&str>,
    rod: Option<bool>,
    tether_color_hex: Option<&str>,
    sprite_rgba_base64: Option<&str>,
    sprite_w: Option<u32>,
    sprite_h: Option<u32>,
) -> Result<(), String> {
    let clean_style = match style.trim().to_ascii_lowercase().as_str() {
        "laser" | "dot" => "laser",
        "feather" | "wand" => "feather",
        "butterfly" => "butterfly",
        "yarn" | "ball" => "yarn",
        "fish" => "fish",
        "custom" => "custom",
        other => {
            return Err(format!(
                "不支持的光标挂件样式: {other}（支持 laser/feather/butterfly/yarn/fish/custom）"
            ));
        }
    };
    let default_color = match clean_style {
        "laser" => (1.0, 0.16, 0.22),
        "butterfly" => (0.38, 0.78, 1.0),
        "yarn" => (0.98, 0.52, 0.68),
        "fish" => (0.28, 0.72, 0.98),
        _ => (0.98, 0.48, 0.24),
    };
    let sprite = if clean_style == "custom" {
        let b64 = sprite_rgba_base64.ok_or_else(|| "custom 光标挂件缺少 spriteRgbaBase64".to_string())?;
        if b64.len() > 120_000 {
            return Err("custom 光标挂件贴图数据超过 120 KB 安全上限".to_string());
        }
        let sw = sprite_w.unwrap_or(0);
        let sh = sprite_h.unwrap_or(0);
        if sw == 0 || sh == 0 || sw > 128 || sh > 128 {
            return Err("custom 光标挂件尺寸须在 1..=128 像素内".to_string());
        }
        let bytes = decode_base64_bytes(b64)?;
        let expected = (sw as usize) * (sh as usize) * 4;
        if bytes.len() != expected {
            return Err(format!("custom 光标挂件像素长度不匹配: {} != {}", bytes.len(), expected));
        }
        Some(std::sync::Arc::new((sw, sh, bytes)))
    } else {
        None
    };
    let cfg = SkillOverlayProp {
        style: clean_style.to_string(),
        color: parse_hex_color(color_hex, default_color),
        size: size.unwrap_or(1.0).clamp(0.4, 2.2),
        rope: physics
            .map(|p| p.eq_ignore_ascii_case("rope"))
            .unwrap_or(clean_style != "laser" && clean_style != "butterfly" && clean_style != "custom"),
        rod: rod.unwrap_or(false),
        tether_color: parse_hex_color(tether_color_hex, (0.98, 0.95, 0.88)),
        sprite,
    };
    if let Ok(mut guard) = skill_overlay_prop_lock().lock() {
        *guard = Some(cfg);
    }
    if !WAND_OVERLAY_ACTIVE.load(Ordering::Acquire)
        && !SKILL_OVERLAY_ACTIVE.swap(true, Ordering::AcqRel)
    {
        let my_gen = SKILL_OVERLAY_GEN.fetch_add(1, Ordering::AcqRel) + 1;
        #[cfg(windows)]
        win_wand_overlay::spawn_skill_prop_thread(my_gen);
        #[cfg(not(windows))]
        let _ = my_gen;
    }
    Ok(())
}

pub fn clear_skill_overlay_prop() {
    SKILL_OVERLAY_GEN.fetch_add(1, Ordering::AcqRel);
    SKILL_OVERLAY_ACTIVE.store(false, Ordering::Release);
    if let Ok(mut guard) = skill_overlay_prop_lock().lock() {
        *guard = None;
    }
}

pub fn restore_system_cursor_if_active() {
    WAND_OVERLAY_ACTIVE.store(false, Ordering::Release);
    clear_skill_overlay_prop();
    #[cfg(windows)]
    win_wand_overlay::restore_default_system_cursors();
}

#[tauri::command]
pub fn skill_stage_get_screen_state(app: AppHandle) -> Option<TeaserWandScreenState> {
    get_teaser_wand_screen_state(app)
}

#[tauri::command]
pub fn skill_stage_move_window(app: AppHandle, x: i32, y: i32) {
    set_teaser_wand_window_pos(app, x, y);
}

#[tauri::command]
pub fn skill_overlay_set_prop(
    style: String,
    color: Option<String>,
    size: Option<f32>,
    physics: Option<String>,
    rod: Option<bool>,
    tether_color: Option<String>,
    sprite_rgba_base64: Option<String>,
    sprite_w: Option<u32>,
    sprite_h: Option<u32>,
) -> Result<(), String> {
    set_skill_overlay_prop(
        &style,
        color.as_deref(),
        size,
        physics.as_deref(),
        rod,
        tether_color.as_deref(),
        sprite_rgba_base64.as_deref(),
        sprite_w,
        sprite_h,
    )
}

#[tauri::command]
pub fn skill_overlay_clear_prop() {
    clear_skill_overlay_prop();
}

#[cfg(windows)]
fn query_cursor_and_work_area() -> Option<(i32, i32, i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) == 0 {
            return None;
        }
        let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if !hmon.is_null() && GetMonitorInfoW(hmon, &mut mi) != 0 {
            let rc = mi.rcWork;
            return Some((pt.x, pt.y, rc.left, rc.top, rc.right, rc.bottom));
        }
        Some((pt.x, pt.y, 0, 0, 1920, 1080))
    }
}

#[cfg(not(windows))]
fn monitor_work_bounds(mon: &tauri::Monitor) -> (i32, i32, i32, i32) {
    let wa = mon.work_area();
    if wa.size.width > 0 && wa.size.height > 0 {
        (
            wa.position.x,
            wa.position.y,
            wa.position.x + wa.size.width as i32,
            wa.position.y + wa.size.height as i32,
        )
    } else {
        let mp = mon.position();
        let ms = mon.size();
        (mp.x, mp.y, mp.x + ms.width as i32, mp.y + ms.height as i32)
    }
}

#[cfg(not(windows))]
fn query_non_win_monitor_bounds(
    win: &tauri::WebviewWindow,
    pt_x: i32,
    pt_y: i32,
    sf: f64,
) -> (i32, i32, i32, i32) {
    let found = win
        .available_monitors()
        .ok()
        .and_then(|mons| {
            mons.into_iter().find(|m| {
                let p = m.position();
                let s = m.size();
                pt_x >= p.x
                    && pt_x < p.x + s.width as i32
                    && pt_y >= p.y
                    && pt_y < p.y + s.height as i32
            })
        })
        .or_else(|| win.current_monitor().ok().flatten())
        .or_else(|| win.primary_monitor().ok().flatten());
    if let Some(mon) = found {
        monitor_work_bounds(&mon)
    } else {
        (
            0,
            0,
            (1920.0 * sf.max(1.0)).round() as i32,
            (1080.0 * sf.max(1.0)).round() as i32,
        )
    }
}

#[cfg(not(windows))]
fn query_non_win_cursor_pos(scale_factor: f64) -> Option<(i32, i32)> {
    #[cfg(target_os = "macos")]
    {
        crate::input_hook::macos_hook::cursor_pos_points().map(|(x, y)| {
            (
                (x * scale_factor).round() as i32,
                (y * scale_factor).round() as i32,
            )
        })
    }
    #[cfg(target_os = "linux")]
    {
        let _ = scale_factor;
        crate::input_hook::linux_hook::cursor_pos()
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
    {
        let _ = scale_factor;
        None
    }
}

#[tauri::command]
pub fn get_teaser_wand_screen_state(app: AppHandle) -> Option<TeaserWandScreenState> {
    let win = app.get_webview_window("main")?;
    let sf = win.scale_factor().unwrap_or(1.0);

    #[cfg(windows)]
    let (win_x, win_y, win_w, win_h) = if crate::win_needs_win7_ulw() {
        crate::win7_layered::get_rect()?
    } else {
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        (pos.x, pos.y, size.width as i32, size.height as i32)
    };
    #[cfg(target_os = "linux")]
    let (win_x, win_y, win_w, win_h) =
        if let Some((x, y, w, h)) = crate::linux_window_client_rect(&win) {
            (x, y, w as i32, h as i32)
        } else {
            let pos = win.outer_position().ok()?;
            let size = win.outer_size().ok()?;
            (pos.x, pos.y, size.width as i32, size.height as i32)
        };
    #[cfg(all(not(windows), not(target_os = "linux")))]
    let (win_x, win_y, win_w, win_h) = {
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        (pos.x, pos.y, size.width as i32, size.height as i32)
    };

    #[cfg(windows)]
    let (cx, cy, ml, mt, mr, mb) = query_cursor_and_work_area().unwrap_or((
        win_x + win_w / 2,
        win_y + win_h / 2,
        0,
        0,
        1920,
        1080,
    ));

    #[cfg(not(windows))]
    let (cx, cy, ml, mt, mr, mb) = {
        let raw_cursor = query_non_win_cursor_pos(sf);
        let (probe_x, probe_y) = raw_cursor.unwrap_or((win_x + win_w / 2, win_y + win_h / 2));
        let (ml, mt, mr, mb) = query_non_win_monitor_bounds(&win, probe_x, probe_y, sf);
        let (cx, cy) = match raw_cursor {
            Some((x, y)) => (x, y),
            None => (probe_x.clamp(ml, mr), probe_y.clamp(mt, mb)),
        };
        (cx, cy, ml, mt, mr, mb)
    };

    Some(TeaserWandScreenState {
        cursor_x: cx,
        cursor_y: cy,
        win_x,
        win_y,
        win_w,
        win_h,
        monitor_left: ml,
        monitor_top: mt,
        monitor_right: mr,
        monitor_bottom: mb,
        scale_factor: sf,
    })
}

#[tauri::command]
pub fn set_teaser_wand_window_pos(app: AppHandle, x: i32, y: i32) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    #[cfg(windows)]
    let is_win7_ulw = crate::win_needs_win7_ulw();
    #[cfg(windows)]
    let (win_w, win_h) = if is_win7_ulw {
        let Some((_, _, w, h)) = crate::win7_layered::get_rect() else {
            return;
        };
        (w, h)
    } else {
        let Ok(s) = win.outer_size() else {
            return;
        };
        (s.width as i32, s.height as i32)
    };
    #[cfg(target_os = "linux")]
    let (win_w, win_h) = if let Some((_, _, w, h)) = crate::linux_window_client_rect(&win) {
        (w as i32, h as i32)
    } else if let Ok(s) = win.outer_size() {
        (s.width as i32, s.height as i32)
    } else {
        return;
    };
    #[cfg(all(not(windows), not(target_os = "linux")))]
    let (win_w, win_h) = match win.outer_size() {
        Ok(s) => (s.width as i32, s.height as i32),
        Err(_) => return,
    };

    #[cfg(windows)]
    let (ml, mt, mr, mb) = {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        };
        unsafe {
            let pt = POINT {
                x: x + win_w / 2,
                y: y + win_h / 2,
            };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if !hmon.is_null() && GetMonitorInfoW(hmon, &mut mi) != 0 {
                (mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom)
            } else {
                (0, 0, 1920, 1080)
            }
        }
    };
    #[cfg(not(windows))]
    let (ml, mt, mr, mb) = {
        let sf = win.scale_factor().unwrap_or(1.0);
        query_non_win_monitor_bounds(&win, x + win_w / 2, y + win_h / 2, sf)
    };

    let max_x = (mr - win_w).max(ml);
    let max_y = (mb - win_h).max(mt);
    let clamped_x = x.clamp(ml, max_x);
    let clamped_y = y.clamp(mt, max_y);

    #[cfg(windows)]
    if is_win7_ulw {
        crate::win7_layered::set_position(clamped_x, clamped_y);
        if crate::win7_layered::is_overlay_active() {
            let _ = win.set_position(tauri::PhysicalPosition::new(clamped_x, clamped_y));
        }
        return;
    }
    let _ = win.set_position(tauri::PhysicalPosition::new(clamped_x, clamped_y));
    #[cfg(target_os = "macos")]
    crate::invalidate_macos_window_geom_cache();
}
