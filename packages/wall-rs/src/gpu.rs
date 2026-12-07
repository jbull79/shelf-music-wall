//! The GPU: one pipeline of tinted, textured quads (flat or in perspective, optionally with rounded
//! corners), batched by texture and clip. Vulkan on the Pi's V3D, Metal on the Mac.

use crate::scene::{Scene, Tex};
use bytemuck::{Pod, Zeroable};
use image::RgbaImage;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use winit::window::Window;

/// The glyph atlas's size (text.rs packs into it).
pub const ATLAS: u32 = 2048;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Inst {
    p01: [f32; 4],
    p23: [f32; 4],
    w: [f32; 4],
    uv: [f32; 4],
    colour: [f32; 4],
    /// radius, rect width, rect height, stroke width (0: filled)
    shape: [f32; 4],
    /// Where in the mask picture (u0, v0, u1, v1); 0..1 of the white one when there is no mask.
    mask_uv: [f32; 4],
    /// The layer of the picture and of the mask: every texture is an array (a shared one holds
    /// many pictures, one a layer; any other has one).
    layers: [u32; 2],
}


const SHADER: &str = r#"
struct Screen { size: vec2<f32>, pad: vec2<f32> };
@group(0) @binding(0) var<uniform> screen: Screen;
@group(1) @binding(0) var tex: texture_2d_array<f32>;
@group(1) @binding(1) var samp: sampler;
@group(2) @binding(0) var mask_tex: texture_2d_array<f32>;
@group(2) @binding(1) var mask_samp: sampler;
struct Out {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) colour: vec4<f32>,
  @location(2) local: vec2<f32>,
  @location(3) @interpolate(flat) shape: vec4<f32>,
  @location(4) mask_uv: vec2<f32>,
  @location(5) @interpolate(flat) layers: vec2<u32>,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) p01: vec4<f32>, @location(1) p23: vec4<f32>,
              @location(2) w: vec4<f32>, @location(3) uv: vec4<f32>, @location(4) colour: vec4<f32>,
              @location(5) shape: vec4<f32>, @location(6) mask_uv: vec4<f32>, @location(7) layers: vec2<u32>) -> Out {
  let c = vec2<f32>(f32(vi & 1u), f32((vi >> 1u) & 1u));
  var p = p01.xy; var ww = w.x;
  if (vi == 1u) { p = p01.zw; ww = w.y; }
  if (vi == 2u) { p = p23.xy; ww = w.z; }
  if (vi == 3u) { p = p23.zw; ww = w.w; }
  var o: Out;
  let ndc = vec2<f32>(p.x / screen.size.x * 2.0 - 1.0, 1.0 - p.y / screen.size.y * 2.0);
  o.pos = vec4<f32>(ndc * ww, 0.0, ww);
  o.uv = mix(uv.xy, uv.zw, c);
  o.colour = colour;
  o.local = c * shape.yz;
  o.shape = shape;
  o.mask_uv = mix(mask_uv.xy, mask_uv.zw, c);
  o.layers = layers;
  return o;
}
@fragment fn fs(i: Out) -> @location(0) vec4<f32> {
  var a = 1.0;
  let half = i.shape.yz * 0.5;
  let st = i.shape.w;
  // one radius for every corner (a face with different ones is rounded by its mask, cover.rs):
  // on the Pi 4 even unexecuted per-corner code here cost every pixel (stage 2, split B)
  let r = min(i.shape.x, min(half.x, half.y));
  if (r > 0.0 || st > 0.0) {
    let q = abs(i.local - half) - (half - vec2<f32>(r, r));
    var d = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
    // a border: only the ring `st` wide inside the edge
    if (st > 0.0) { d = abs(d + st * 0.5) - st * 0.5; }
    let aa = max(fwidth(d), 0.0001);
    a = clamp(0.5 - d / aa, 0.0, 1.0);
  }
  let c = textureSample(tex, samp, i.uv, i.layers.x) * i.colour;
  let m = textureSample(mask_tex, mask_samp, i.mask_uv, i.layers.y).a;
  return vec4<f32>(c.rgb, c.a * a * m);
}
// The same for a quad with no mask: the mask's sample skipped (on the Pi 4 it was ~0.7 ms of a
// moving frame's worst, 2026-10-19)
@fragment fn fs_plain(i: Out) -> @location(0) vec4<f32> {
  var a = 1.0;
  let half = i.shape.yz * 0.5;
  let st = i.shape.w;
  let r = min(i.shape.x, min(half.x, half.y));
  if (r > 0.0 || st > 0.0) {
    let q = abs(i.local - half) - (half - vec2<f32>(r, r));
    var d = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
    if (st > 0.0) { d = abs(d + st * 0.5) - st * 0.5; }
    let aa = max(fwidth(d), 0.0001);
    a = clamp(0.5 - d / aa, 0.0, 1.0);
  }
  let c = textureSample(tex, samp, i.uv, i.layers.x) * i.colour;
  return vec4<f32>(c.rgb, c.a * a);
}
"#;

pub enum FrameError {
    /// The GPU went away: the caller exits non-zero and systemd starts the wall again.
    Lost,
    /// Nothing to draw into this time (a resize, a screen switching off); draw again later.
    Skip,
}

struct Bound {
    bind: wgpu::BindGroup,
    _tex: wgpu::Texture,
}

/// A picture on the GPU: its own texture, or a layer of a shared array of pictures its size.
enum Img {
    Own(Bound),
    Layer { arr: usize, layer: u32 },
}

/// A texture array of same-size pictures, one a layer: they all draw from one binding (a row of
/// spines in one call), and a whole layer is written by the GPU's fast copy (on the Pi 4, 40 layers
/// in 3.6 ms; 40 slots of one big texture took 12-19 ms, and write_texture 45-60 ms of CPU).
struct Arr {
    b: Bound,
    w: u32,
    h: u32,
    free: Vec<u32>,
    used: u32,
}

/// Layers in a shared array: the 200-picture budget and room for what scrolls in next.
const LAYERS: u32 = 224;

/// Which texture a run of quads is drawn with.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Bind {
    White,
    Glyphs,
    Own(u64),
    Arr(usize),
}

pub struct Gpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    surface: Option<(wgpu::Surface<'static>, wgpu::SurfaceConfiguration)>,
    /// The drawing size in device pixels (the surface's, or the headless target's).
    size: (u32, u32),
    format: wgpu::TextureFormat,
    tex_format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    /// The same, its fragment never reading a mask: for the quads that have none.
    plain: wgpu::RenderPipeline,
    /// Of the last frame's draws, how many went through `plain`.
    pub plain_draws: usize,
    screen: wgpu::Buffer,
    screen_bind: wgpu::BindGroup,
    tex_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    repeat: wgpu::Sampler,
    inst: wgpu::Buffer,
    inst_cap: usize,
    /// Reused each frame: the instance data before it goes to the GPU.
    scratch: Vec<Inst>,
    white: Bound,
    glyphs: Bound,
    images: HashMap<u64, Img>,
    arrays: Vec<Option<Arr>>,
    /// Draw calls in the last frame.
    draws: usize,
    /// This frame's shared-array uploads, rows padded into one run of bytes, and where each goes
    /// (array, layer, w, h, offset, stride): one staging buffer and a copy each, in the frame's
    /// own commands (a write_texture call each cost the Pi 4 1-2 ms of CPU).
    staging: Vec<u8>,
    copies: Vec<(usize, u32, u32, u32, u64, u32)>,
    /// Time spent in uploads since the last `take_upload_ms`: staging, (unused), new arrays (ms).
    upload_ms: [f32; 3],
    lost: Arc<AtomicBool>,
    /// When frames started failing to reach the screen; after FAILING_LIMIT it counts as lost.
    failing_since: Option<std::time::Instant>,
    pub info: String,
}

/// A screen that will not take frames for this long is treated as lost (systemd restarts the wall).
const FAILING_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

impl Gpu {
    pub fn new(window: Arc<Window>) -> Result<Gpu, String> {
        let instance = instance();
        let surface = instance.create_surface(window.clone()).map_err(|e| format!("surface: {e}"))?;
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: Some(&surface),
            force_fallback_adapter: false,
        }))
        .ok_or("no GPU adapter")?;
        let size = window.inner_size();
        let caps = surface.get_capabilities(&adapter);
        // Not sRGB: Chromium blends in gamma space, so CSS colours go in and come out as they are.
        let format = caps.formats.iter().copied().find(|f| !f.is_srgb()).or(caps.formats.first().copied()).ok_or("no surface formats")?;
        let mut config = surface.get_default_config(&adapter, size.width.max(1), size.height.max(1)).ok_or("surface config")?;
        config.format = format;
        config.present_mode = wgpu::PresentMode::AutoVsync;
        config.desired_maximum_frame_latency = 2;
        let mut g = Gpu::build(&adapter, format, (config.width, config.height))?;
        surface.configure(&g.device, &config);
        g.surface = Some((surface, config));
        Ok(g)
    }

    /// No window: draws only into `read_back` (tests).
    pub fn new_headless(w: u32, h: u32) -> Option<Gpu> {
        let instance = instance();
        let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
        Gpu::build(&adapter, wgpu::TextureFormat::Rgba8Unorm, (w, h)).ok()
    }

    fn build(adapter: &wgpu::Adapter, format: wgpu::TextureFormat, size: (u32, u32)) -> Result<Gpu, String> {
        let ai = adapter.get_info();
        let info = format!("{} ({:?})", ai.name, ai.backend);
        // The adapter's own limits: the Pi 4's V3D offers 4 colour attachments, fewer than wgpu's defaults.
        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: None,
                required_features: wgpu::Features::empty(),
                required_limits: adapter.limits(),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| format!("device: {e}"))?;
        let lost = Arc::new(AtomicBool::new(false));
        let flag = lost.clone();
        device.set_device_lost_callback(move |reason, msg| {
            if reason != wgpu::DeviceLostReason::Destroyed {
                log::error!("GPU device lost: {msg}");
                flag.store(true, Ordering::SeqCst);
            }
        });
        let flag = lost.clone();
        device.on_uncaptured_error(Box::new(move |e| {
            log::error!("GPU error: {e}");
            flag.store(true, Ordering::SeqCst);
        }));
        // Pictures as they are (gamma space), to match the surface.
        let tex_format = wgpu::TextureFormat::Rgba8Unorm;
        let uniform = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::VERTEX,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
            count: None,
        };
        let screen_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &[uniform(0)] });
        let tex_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2Array,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let screen = device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let screen_bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &screen_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: screen.as_entire_binding() }],
        });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: None, source: wgpu::ShaderSource::Wgsl(SHADER.into()) });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&screen_layout, &tex_layout, &tex_layout],
            push_constant_ranges: &[],
        });
        let make = |fragment: &str| device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<Inst>() as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Uint32x2],
                }],
            },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some(fragment),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format, blend: Some(wgpu::BlendState::ALPHA_BLENDING), write_mask: wgpu::ColorWrites::ALL })],
            }),
            primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleStrip, ..Default::default() },
            depth_stencil: None,
            multisample: Default::default(),
            multiview: None,
            cache: None,
        });
        let pipeline = make("fs");
        let plain = make("fs_plain");
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        // For pictures that repeat across their quad (the boards' wood).
        let repeat = device.create_sampler(&wgpu::SamplerDescriptor {
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::Repeat,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let inst_cap = 1024;
        let inst = instance_buffer(&device, inst_cap);
        let white = bound(&device, &queue, &tex_layout, &sampler, tex_format, &RgbaImage::from_pixel(1, 1, image::Rgba([255; 4])));
        let glyphs = bound(&device, &queue, &tex_layout, &sampler, tex_format, &RgbaImage::new(ATLAS, ATLAS));
        Ok(Gpu {
            device, queue, surface: None, size, format, tex_format, pipeline, plain, plain_draws: 0, screen, screen_bind, tex_layout, sampler, repeat, inst, inst_cap, scratch: Vec::new(),
            white, glyphs, images: HashMap::new(), arrays: Vec::new(), draws: 0, staging: Vec::new(), copies: Vec::new(), upload_ms: [0.0; 3], lost, failing_since: None, info,
        })
    }

    pub fn resize(&mut self, w: u32, h: u32) {
        self.size = (w.max(1), h.max(1));
        if let Some((surface, config)) = &mut self.surface {
            config.width = self.size.0;
            config.height = self.size.1;
            surface.configure(&self.device, config);
        }
    }

    pub fn upload(&mut self, id: u64, img: &RgbaImage) {
        self.drop_image(id);
        if !self.fits(img) {
            return;
        }
        let b = bound(&self.device, &self.queue, &self.tex_layout, &self.sampler, self.tex_format, img);
        self.images.insert(id, Img::Own(b));
    }

    /// Whether the GPU takes a texture this size. One it doesn't would end the wall, so it is
    /// left out: the shelf draws what stands in for it.
    fn fits(&self, img: &RgbaImage) -> bool {
        let max = self.device.limits().max_texture_dimension_2d;
        let ok = img.width() <= max && img.height() <= max;
        if !ok {
            log::warn!("a {}x{} picture is past the GPU's {max} px: left out", img.width(), img.height());
        }
        ok
    }

    /// As `upload`, for a picture that repeats when its quad's uv runs past 0..1.
    pub fn upload_tiled(&mut self, id: u64, img: &RgbaImage) {
        self.drop_image(id);
        if !self.fits(img) {
            return;
        }
        let b = bound(&self.device, &self.queue, &self.tex_layout, &self.repeat, self.tex_format, img);
        self.images.insert(id, Img::Own(b));
    }

    /// As `upload`, into a layer of the shared array for pictures this size, so they draw together
    /// (spines, titles). One too big for an array gets its own texture.
    pub fn upload_atlas(&mut self, id: u64, img: &RgbaImage) {
        self.drop_image(id);
        let (w, h) = img.dimensions();
        let max = self.device.limits().max_texture_dimension_2d;
        if w == 0 || h == 0 || w > max || h > max {
            return self.upload(id, img);
        }
        let arr = self.array_for(w, h);
        let a = self.arrays[arr].as_mut().unwrap();
        let layer = a.free.pop().unwrap();
        a.used += 1;
        let t = std::time::Instant::now();
        let stride = (w * 4).div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT) * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let offset = self.staging.len() as u64;
        for row in img.as_raw().chunks_exact((w * 4) as usize) {
            let start = self.staging.len();
            self.staging.extend_from_slice(row);
            self.staging.resize(start + stride as usize, 0);
        }
        self.copies.push((arr, layer, w, h, offset, stride));
        self.upload_ms[0] += t.elapsed().as_secs_f32() * 1000.0;
        self.images.insert(id, Img::Layer { arr, layer });
    }

    /// The shared array for `w`×`h` pictures with a layer free, made if there is none (making one
    /// costs ~40 ms on the Pi 4: `reserve` it while the splash is up).
    fn array_for(&mut self, w: u32, h: u32) -> usize {
        if let Some(i) = self.arrays.iter().position(|a| a.as_ref().is_some_and(|a| (a.w, a.h) == (w, h) && !a.free.is_empty())) {
            return i;
        }
        let t = std::time::Instant::now();
        let layers = LAYERS.min(self.device.limits().max_texture_array_layers);
        let b = blank(&self.device, &self.tex_layout, &self.sampler, self.tex_format, w, h, layers);
        let a = Arr { b, w, h, free: (0..layers).rev().collect(), used: 0 };
        let i = match self.arrays.iter().position(|a| a.is_none()) {
            Some(i) => {
                self.arrays[i] = Some(a);
                i
            }
            None => {
                self.arrays.push(Some(a));
                self.arrays.len() - 1
            }
        };
        self.upload_ms[2] += t.elapsed().as_secs_f32() * 1000.0;
        i
    }

    /// Free layers in the shared arrays for `w`×`h` pictures; `None` when there is no such array
    /// yet (the first upload makes one, as `reserve` does behind the splash).
    pub fn free_layers(&self, w: u32, h: u32) -> Option<u32> {
        let mut any = false;
        let mut n = 0;
        for a in self.arrays.iter().flatten().filter(|a| (a.w, a.h) == (w, h)) {
            any = true;
            n += a.free.len() as u32;
        }
        any.then_some(n)
    }

    /// Make the shared array for `w`×`h` pictures now, before any arrives (behind the splash).
    pub fn reserve(&mut self, w: u32, h: u32) {
        let max = self.device.limits().max_texture_dimension_2d;
        if w > 0 && h > 0 && w <= max && h <= max {
            self.array_for(w, h);
        }
    }

    pub fn drop_image(&mut self, id: u64) {
        if let Some(Img::Layer { arr, layer }) = self.images.remove(&id) {
            if let Some(a) = self.arrays[arr].as_mut() {
                a.free.push(layer);
                a.used -= 1; // an empty array is kept: making one costs the Pi 4 ~40 ms
            }
        }
    }

    /// Let go of empty shared arrays (after a resize, when every picture is the wrong size).
    pub fn trim_pages(&mut self) {
        for a in &mut self.arrays {
            if a.as_ref().is_some_and(|a| a.used == 0) {
                *a = None;
            }
        }
        // copies still waiting (a frame was skipped) for an array let go must not land in the one
        // made in its slot next: it may be smaller, and a copy past its edge ends the wall
        let arrays = &self.arrays;
        self.copies.retain(|c| arrays[c.0].is_some());
    }

    /// Upload time since the last call: staging, (unused), new arrays (ms).
    pub fn take_upload_ms(&mut self) -> [f32; 3] {
        std::mem::take(&mut self.upload_ms)
    }

    /// Shared arrays in use.
    pub fn atlas_pages(&self) -> usize {
        self.arrays.iter().flatten().count()
    }

    /// Draw calls in the last frame drawn.
    pub fn draws(&self) -> usize {
        self.draws
    }

    /// A run's texture and its layer.
    fn resolve(&self, t: Tex) -> Option<(Bind, u32)> {
        Some(match t {
            Tex::White => (Bind::White, 0),
            Tex::Glyphs => (Bind::Glyphs, 0),
            Tex::Image(id) => match self.images.get(&id)? {
                Img::Own(_) => (Bind::Own(id), 0),
                Img::Layer { arr, layer } => (Bind::Arr(*arr), *layer),
            },
        })
    }

    fn bind_of(&self, b: Bind) -> Option<&wgpu::BindGroup> {
        Some(match b {
            Bind::White => &self.white.bind,
            Bind::Glyphs => &self.glyphs.bind,
            Bind::Own(id) => match self.images.get(&id)? {
                Img::Own(o) => &o.bind,
                Img::Layer { .. } => return None,
            },
            Bind::Arr(a) => &self.arrays.get(a)?.as_ref()?.b.bind,
        })
    }

    pub fn has_image(&self, id: u64) -> bool {
        self.images.contains_key(&id)
    }

    /// Write glyph pixels into the atlas at (x, y).
    pub fn write_glyphs(&mut self, x: u32, y: u32, img: &RgbaImage) {
        let (w, h) = img.dimensions();
        if w == 0 || h == 0 {
            return;
        }
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &self.glyphs._tex, mip_level: 0, origin: wgpu::Origin3d { x, y, z: 0 }, aspect: wgpu::TextureAspect::All },
            img.as_raw(),
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4 * w), rows_per_image: Some(h) },
            wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        );
    }

    pub fn clear_glyphs(&mut self) {
        self.glyphs = bound(&self.device, &self.queue, &self.tex_layout, &self.sampler, self.tex_format, &RgbaImage::new(ATLAS, ATLAS));
    }

    /// Draw a frame. On `Skip` the caller asks again a little later (never at once in a loop): the
    /// screen may be switching off or changing size. Failing for FAILING_LIMIT becomes `Lost`.
    pub fn present(&mut self, scene: &Scene, logical: [f32; 2]) -> Result<(), FrameError> {
        if self.lost.load(Ordering::SeqCst) {
            return Err(FrameError::Lost);
        }
        let Some((surface, config)) = &mut self.surface else { return Err(FrameError::Skip) };
        let frame = match surface.get_current_texture() {
            Ok(f) => f,
            Err(e) => {
                if matches!(e, wgpu::SurfaceError::OutOfMemory) {
                    return Err(FrameError::Lost);
                }
                if matches!(e, wgpu::SurfaceError::Lost | wgpu::SurfaceError::Outdated) {
                    config.width = self.size.0;
                    config.height = self.size.1;
                    surface.configure(&self.device, config);
                }
                let since = *self.failing_since.get_or_insert_with(std::time::Instant::now);
                if since.elapsed() > FAILING_LIMIT {
                    log::error!("the screen has taken no frame for {} s ({e}); giving up", FAILING_LIMIT.as_secs());
                    return Err(FrameError::Lost);
                }
                return Err(FrameError::Skip);
            }
        };
        self.failing_since = None;
        let view = frame.texture.create_view(&Default::default());
        let enc = self.encode(scene, logical, &view);
        self.queue.submit([enc.finish()]);
        frame.present();
        Ok(())
    }

    /// Draw the scene into a texture of the current size and return its pixels.
    pub fn read_back(&mut self, scene: &Scene, logical: [f32; 2]) -> RgbaImage {
        let (w, h) = self.size;
        let target = self.device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: self.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = target.create_view(&Default::default());
        let mut enc = self.encode(scene, logical, &view);
        let padded = (4 * w).div_ceil(256) * 256;
        let buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: (padded * h) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        enc.copy_texture_to_buffer(
            target.as_image_copy(),
            wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(padded), rows_per_image: Some(h) } },
            wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        );
        self.queue.submit([enc.finish()]);
        buf.slice(..).map_async(wgpu::MapMode::Read, |_| {});
        self.device.poll(wgpu::Maintain::Wait);
        let data = buf.slice(..).get_mapped_range();
        let bgra = matches!(self.format, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Bgra8UnormSrgb);
        RgbaImage::from_fn(w, h, |x, y| {
            let i = (y * padded + x * 4) as usize;
            let p = &data[i..i + 4];
            image::Rgba(if bgra { [p[2], p[1], p[0], 255] } else { [p[0], p[1], p[2], 255] })
        })
    }

    fn encode(&mut self, scene: &Scene, logical: [f32; 2], view: &wgpu::TextureView) -> wgpu::CommandEncoder {
        let quads = scene.quads();
        if quads.len() > self.inst_cap {
            self.inst_cap = quads.len().next_power_of_two();
            self.inst = instance_buffer(&self.device, self.inst_cap);
        }
        // Each run's texture, and its quads' layer in it: runs from the same array then draw as one.
        struct Run {
            bind: Bind,
            mask: Bind,
            /// It has a mask to read (else the plain pipeline draws it).
            masked: bool,
            clip: Option<crate::geom::Rect>,
            range: std::ops::Range<u32>,
        }
        let mut inst = std::mem::take(&mut self.scratch);
        inst.clear();
        inst.extend(quads.iter().map(|q| Inst {
            p01: [q.corners[0][0], q.corners[0][1], q.corners[1][0], q.corners[1][1]],
            p23: [q.corners[2][0], q.corners[2][1], q.corners[3][0], q.corners[3][1]],
            w: q.w,
            uv: q.uv,
            colour: q.colour,
            shape: [q.radii[0], q.size[0], q.size[1], q.stroke],
            mask_uv: q.mask.map(|m| m.1).unwrap_or([0.0, 0.0, 1.0, 1.0]),
            layers: [0, 0],
        }));
        let mut runs: Vec<Run> = Vec::new();
        for b in scene.batches() {
            // dropped since the scene was built: skip, the next frame has it right
            let Some((bind, layer)) = self.resolve(b.tex) else { continue };
            // its mask is not there: draw nothing rather than all of it
            let Some((mask, mlayer)) = self.resolve(b.mask.unwrap_or(Tex::White)) else { continue };
            for i in b.range.clone() {
                inst[i as usize].layers = [layer, mlayer];
            }
            match runs.last_mut() {
                Some(r) if r.bind == bind && r.mask == mask && r.masked == b.mask.is_some() && r.clip == b.clip && r.range.end == b.range.start => r.range.end = b.range.end,
                _ => runs.push(Run { bind, mask, masked: b.mask.is_some(), clip: b.clip, range: b.range.clone() }),
            }
        }
        self.queue.write_buffer(&self.inst, 0, bytemuck::cast_slice(&inst));
        self.scratch = inst;
        self.queue.write_buffer(&self.screen, 0, bytemuck::cast_slice(&[logical[0], logical[1], 0.0, 0.0]));
        let (sw, sh) = self.size;
        let scale = sw as f32 / logical[0].max(1.0);
        let mut enc = self.device.create_command_encoder(&Default::default());
        // the frame's atlas uploads first: one staging buffer, a copy each
        if !self.copies.is_empty() {
            let buf = self.device.create_buffer(&wgpu::BufferDescriptor { label: None, size: self.staging.len() as u64, usage: wgpu::BufferUsages::COPY_SRC, mapped_at_creation: true });
            buf.slice(..).get_mapped_range_mut().copy_from_slice(&self.staging);
            buf.unmap();
            for (arr, layer, w, h, offset, stride) in self.copies.drain(..) {
                let Some(a) = self.arrays.get(arr).and_then(|a| a.as_ref()) else { continue };
                enc.copy_buffer_to_texture(
                    wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset, bytes_per_row: Some(stride), rows_per_image: Some(h) } },
                    wgpu::TexelCopyTextureInfo { texture: &a.b._tex, mip_level: 0, origin: wgpu::Origin3d { x: 0, y: 0, z: layer }, aspect: wgpu::TextureAspect::All },
                    wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                );
            }
            self.staging.clear();
        }
        {
            let c = scene.clear;
            let mut rp = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r: c[0] as f64, g: c[1] as f64, b: c[2] as f64, a: c[3] as f64 }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            rp.set_pipeline(&self.pipeline);
            rp.set_bind_group(0, &self.screen_bind, &[]);
            rp.set_vertex_buffer(0, self.inst.slice(..));
            let (mut draws, mut plain) = (0, 0);
            let mut masked = true;
            for r in &runs {
                let (Some(bind), Some(mask)) = (self.bind_of(r.bind), self.bind_of(r.mask)) else { continue };
                match r.clip {
                    None => rp.set_scissor_rect(0, 0, sw, sh),
                    Some(c) => {
                        let x0 = (c.x * scale).floor().clamp(0.0, sw as f32) as u32;
                        let y0 = (c.y * scale).floor().clamp(0.0, sh as f32) as u32;
                        let x1 = (c.right() * scale).ceil().clamp(0.0, sw as f32) as u32;
                        let y1 = (c.bottom() * scale).ceil().clamp(0.0, sh as f32) as u32;
                        if x1 <= x0 || y1 <= y0 {
                            continue;
                        }
                        rp.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
                    }
                }
                // the pipeline changes only where the runs go from masked to not
                if r.masked != masked {
                    masked = r.masked;
                    rp.set_pipeline(if masked { &self.pipeline } else { &self.plain });
                }
                rp.set_bind_group(1, bind, &[]);
                rp.set_bind_group(2, mask, &[]);
                rp.draw(0..4, r.range.clone());
                draws += 1;
                plain += usize::from(!masked);
            }
            self.draws = draws;
            self.plain_draws = plain;
        }
        enc
    }
}

fn instance() -> wgpu::Instance {
    let backends = wgpu::Backends::from_env().unwrap_or(wgpu::Backends::all());
    wgpu::Instance::new(&wgpu::InstanceDescriptor { backends, ..Default::default() })
}

fn instance_buffer(device: &wgpu::Device, cap: usize) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: (cap * std::mem::size_of::<Inst>()) as u64,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

/// A texture with nothing written into it yet (a shared array: its layers are written as they fill).
fn blank(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, sampler: &wgpu::Sampler, format: wgpu::TextureFormat, w: u32, h: u32, layers: u32) -> Bound {
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d { width: w.max(1), height: h.max(1), depth_or_array_layers: layers.max(1) },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let view = tex.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout,
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
        ],
    });
    Bound { bind, _tex: tex }
}

fn bound(device: &wgpu::Device, queue: &wgpu::Queue, layout: &wgpu::BindGroupLayout, sampler: &wgpu::Sampler, format: wgpu::TextureFormat, img: &RgbaImage) -> Bound {
    let (w, h) = img.dimensions();
    let size = wgpu::Extent3d { width: w.max(1), height: h.max(1), depth_or_array_layers: 1 };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    if w > 0 && h > 0 {
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            img.as_raw(),
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4 * w), rows_per_image: Some(h) },
            size,
        );
    }
    let view = tex.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout,
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) },
            wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(sampler) },
        ],
    });
    Bound { bind, _tex: tex }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Rect;
    use crate::scene::{Quad, Scene, Tex};

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn free_layers_counts_what_an_upload_can_take() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        assert_eq!(g.free_layers(8, 4), None, "no array of that size yet");
        g.reserve(8, 4);
        let n = g.free_layers(8, 4).unwrap();
        assert!(n > 0);
        g.upload_atlas(1, &RgbaImage::new(8, 4));
        assert_eq!(g.free_layers(8, 4), Some(n - 1));
        g.drop_image(1);
        assert_eq!(g.free_layers(8, 4), Some(n));
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn draws_a_red_square_and_rounds_its_corners() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::White, Quad::rect(Rect { x: 5.0, y: 5.0, w: 10.0, h: 10.0 }, [1.0, 0.0, 0.0, 1.0]));
        let mut q = Quad::rect(Rect { x: 20.0, y: 5.0, w: 10.0, h: 10.0 }, [1.0, 0.0, 0.0, 1.0]);
        q.radii = [4.0; 4];
        s.push(Tex::White, q);
        let img = g.read_back(&s, [40.0, 40.0]);
        assert!(img.get_pixel(10, 10)[0] > 240, "{:?}", img.get_pixel(10, 10));
        assert!(img.get_pixel(2, 2)[0] < 10);
        assert!(img.get_pixel(20, 5)[0] < img.get_pixel(25, 10)[0], "corner should be cut");
    }

    fn solid(w: u32, h: u32, c: [u8; 4]) -> RgbaImage {
        RgbaImage::from_pixel(w, h, image::Rgba(c))
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn pictures_on_one_page_draw_in_one_call() {
        let Some(mut g) = Gpu::new_headless(60, 40) else { panic!("no GPU adapter") };
        let cs = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
        for (i, c) in cs.iter().enumerate() {
            g.upload_atlas(i as u64 + 1, &solid(10, 20, *c));
        }
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        for i in 0..3 {
            s.push(Tex::Image(i as u64 + 1), Quad::rect(Rect { x: 5.0 + i as f32 * 18.0, y: 5.0, w: 15.0, h: 30.0 }, [1.0; 4]));
        }
        let img = g.read_back(&s, [60.0, 40.0]);
        assert_eq!(g.draws(), 1, "one page, one call");
        for (i, c) in cs.iter().enumerate() {
            let x0 = 5 + i as u32 * 18;
            for x in [x0, x0 + 7, x0 + 14] {
                let p = img.get_pixel(x, 20).0;
                assert!((0..3).all(|k| (p[k] as i32 - c[k] as i32).abs() < 8), "slot {i} at x {x}: {p:?} (a neighbour bled in?)");
            }
        }
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_dropped_slot_is_used_again() {
        let Some(mut g) = Gpu::new_headless(20, 20) else { panic!("no GPU adapter") };
        g.upload_atlas(1, &solid(10, 10, [255, 0, 0, 255]));
        g.upload_atlas(2, &solid(10, 10, [0, 255, 0, 255]));
        g.drop_image(1);
        assert!(!g.has_image(1));
        g.upload_atlas(3, &solid(10, 10, [0, 0, 255, 255]));
        assert_eq!(g.atlas_pages(), 1);
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::Image(3), Quad::rect(Rect { x: 0.0, y: 0.0, w: 20.0, h: 20.0 }, [1.0; 4]));
        assert_eq!(g.read_back(&s, [20.0, 20.0]).get_pixel(10, 10).0, [0, 0, 255, 255]);
        g.drop_image(2);
        g.drop_image(3);
        assert_eq!(g.atlas_pages(), 1, "an empty page is kept for what comes next (letting it go stalled the Pi)");
        g.trim_pages();
        assert_eq!(g.atlas_pages(), 0, "and let go on a trim (a resize)");
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_stroked_quad_is_a_border_with_a_clear_middle() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::White, Quad { stroke: 2.0, radii: [6.0; 4], ..Quad::rect(Rect { x: 5.0, y: 5.0, w: 30.0, h: 30.0 }, [1.0, 0.0, 0.0, 1.0]) });
        s.push(Tex::White, Quad { stroke: 1.0, ..Quad::rect(Rect { x: 0.0, y: 0.0, w: 4.0, h: 4.0 }, [0.0, 1.0, 0.0, 1.0]) });
        let img = g.read_back(&s, [40.0, 40.0]);
        assert!(img.get_pixel(20, 6)[0] > 200, "the top edge: {:?}", img.get_pixel(20, 6));
        assert!(img.get_pixel(20, 20)[0] < 10, "the middle is clear: {:?}", img.get_pixel(20, 20));
        assert!(img.get_pixel(0, 2)[1] > 200 && img.get_pixel(2, 2)[1] < 100, "a square border too: {:?} {:?}", img.get_pixel(0, 2), img.get_pixel(2, 2));
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_picture_past_the_gpu_limit_is_left_out_not_fatal() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let max = g.device.limits().max_texture_dimension_2d;
        g.upload(7, &RgbaImage::new(max + 1, 1));
        g.upload_tiled(8, &RgbaImage::new(1, max + 1));
        g.upload_atlas(9, &RgbaImage::new(max + 1, 2));
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::Image(7), Quad::rect(Rect { x: 0.0, y: 0.0, w: 40.0, h: 40.0 }, [1.0; 4]));
        g.read_back(&s, [40.0, 40.0]);
        assert!(!g.lost.load(Ordering::SeqCst), "the device took an invalid texture");
        assert!(!g.has_image(7) && !g.has_image(8) && !g.has_image(9));
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn copies_for_an_array_let_go_do_not_land_in_the_next_one() {
        // a frame skipped after an upload, then a resize: the slot is re-made smaller
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        g.upload_atlas(1, &RgbaImage::new(20, 10));
        g.drop_image(1);
        g.trim_pages();
        g.reserve(10, 5);
        g.read_back(&Scene::new([0.0, 0.0, 0.0, 1.0]), [40.0, 40.0]);
        assert!(!g.lost.load(Ordering::SeqCst), "a copy went past its array's edge");
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_clip_hides_what_is_outside_it() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.clip(Some(Rect { x: 0.0, y: 0.0, w: 20.0, h: 40.0 }));
        s.push(Tex::White, Quad::rect(Rect { x: 0.0, y: 0.0, w: 40.0, h: 40.0 }, [0.0, 1.0, 0.0, 1.0]));
        let img = g.read_back(&s, [40.0, 40.0]);
        assert!(img.get_pixel(10, 10)[1] > 240);
        assert!(img.get_pixel(30, 10)[1] < 10);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn an_uploaded_image_is_drawn() {
        let Some(mut g) = Gpu::new_headless(20, 20) else { panic!("no GPU adapter") };
        g.upload(7, &image::RgbaImage::from_pixel(2, 2, image::Rgba([0, 0, 255, 255])));
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::Image(7), Quad::rect(Rect { x: 0.0, y: 0.0, w: 20.0, h: 20.0 }, [1.0; 4]));
        assert!(g.read_back(&s, [20.0, 20.0]).get_pixel(10, 10)[2] > 240);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn colours_and_blending_match_chromium() {
        // Chromium blends in gamma space: CSS hex in, the same bytes out, half white over black = 128.
        let Some(mut g) = Gpu::new_headless(20, 20) else { panic!("no GPU adapter") };
        let mut s = Scene::new([10.0 / 255.0, 10.0 / 255.0, 12.0 / 255.0, 1.0]);
        s.push(Tex::White, Quad::rect(Rect { x: 10.0, y: 0.0, w: 10.0, h: 20.0 }, [1.0, 1.0, 1.0, 0.5]));
        let img = g.read_back(&s, [20.0, 20.0]);
        let bg = img.get_pixel(2, 2);
        assert!((bg[0] as i32 - 10).abs() <= 1 && (bg[2] as i32 - 12).abs() <= 1, "{bg:?}");
        let half = img.get_pixel(15, 10)[0] as i32;
        assert!((half - 132).abs() <= 3, "{half}"); // 10 + (255-10)/2
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_turned_rounded_quad_still_draws() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        let mut q = Quad::rect(Rect { x: 10.0, y: 10.0, w: 20.0, h: 20.0 }, [1.0, 0.0, 0.0, 1.0]);
        q.corners = [q.corners[2], q.corners[0], q.corners[3], q.corners[1]]; // turned 90 degrees
        q.radii = [4.0; 4];
        s.push(Tex::White, q);
        assert!(g.read_back(&s, [40.0, 40.0]).get_pixel(20, 20)[0] > 240);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_clip_is_in_logical_pixels_at_twice_the_density() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.clip(Some(Rect { x: 0.0, y: 0.0, w: 10.0, h: 20.0 })); // logical 20x20 screen at scale 2
        s.push(Tex::White, Quad::rect(Rect { x: 0.0, y: 0.0, w: 20.0, h: 20.0 }, [0.0, 1.0, 0.0, 1.0]));
        let img = g.read_back(&s, [20.0, 20.0]);
        assert!(img.get_pixel(18, 20)[1] > 240 && img.get_pixel(22, 20)[1] < 10);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_quad_in_perspective_is_drawn() {
        let Some(mut g) = Gpu::new_headless(40, 40) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        let mut q = Quad::rect(Rect { x: 5.0, y: 5.0, w: 30.0, h: 30.0 }, [1.0, 0.0, 0.0, 1.0]);
        q.corners = [[5.0, 5.0], [30.0, 10.0], [5.0, 35.0], [30.0, 30.0]];
        q.w = [1.0, 1.4, 1.0, 1.4]; // the right edge turned away
        s.push(Tex::White, q);
        let img = g.read_back(&s, [40.0, 40.0]);
        assert!(img.get_pixel(15, 20)[0] > 240 && img.get_pixel(36, 20)[0] < 10);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_missing_picture_is_skipped_and_the_rest_drawn() {
        let Some(mut g) = Gpu::new_headless(20, 20) else { panic!("no GPU adapter") };
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::Image(404), Quad::rect(Rect { x: 0.0, y: 0.0, w: 10.0, h: 20.0 }, [1.0; 4]));
        s.push(Tex::White, Quad::rect(Rect { x: 10.0, y: 0.0, w: 10.0, h: 20.0 }, [0.0, 0.0, 1.0, 1.0]));
        let img = g.read_back(&s, [20.0, 20.0]);
        assert!(img.get_pixel(15, 10)[2] > 240 && img.get_pixel(5, 10)[2] < 10);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_mask_cuts_a_quad() {
        let Some(mut g) = Gpu::new_headless(20, 20) else { panic!("no GPU adapter") };
        let mut m = image::RgbaImage::new(2, 1);
        m.put_pixel(0, 0, image::Rgba([255, 255, 255, 255])); // left half opaque, right clear
        g.upload(9, &m);
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        let mut q = Quad::rect(Rect { x: 0.0, y: 0.0, w: 20.0, h: 20.0 }, [1.0; 4]);
        q.mask = Some((Tex::Image(9), [0.0, 0.0, 1.0, 1.0]));
        s.push(Tex::White, q);
        let img = g.read_back(&s, [20.0, 20.0]);
        assert!(img.get_pixel(2, 10)[0] > 240 && img.get_pixel(18, 10)[0] < 15, "{:?} {:?}", img.get_pixel(2, 10), img.get_pixel(18, 10));
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_quad_with_no_mask_skips_the_mask_and_draws_the_same() {
        let Some(mut g) = Gpu::new_headless(30, 10) else { panic!("no GPU adapter") };
        let mut m = image::RgbaImage::new(2, 1);
        m.put_pixel(0, 0, image::Rgba([255, 255, 255, 255]));
        g.upload(9, &m);
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::White, Quad::rect(Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }, [1.0, 0.0, 0.0, 1.0]));
        let mut q = Quad::rect(Rect { x: 10.0, y: 0.0, w: 10.0, h: 10.0 }, [0.0, 1.0, 0.0, 1.0]);
        q.mask = Some((Tex::Image(9), [0.0, 0.0, 1.0, 1.0]));
        s.push(Tex::White, q);
        s.push(Tex::White, Quad::rounded(Rect { x: 20.0, y: 0.0, w: 10.0, h: 10.0 }, 2.0, [0.0, 0.0, 1.0, 1.0]));
        let img = g.read_back(&s, [30.0, 10.0]);
        assert!(img.get_pixel(5, 5)[0] > 240, "plain red");
        assert!(img.get_pixel(12, 5)[1] > 240 && img.get_pixel(18, 5)[1] < 15, "the mask still cuts: {:?}", img.get_pixel(18, 5));
        assert!(img.get_pixel(25, 5)[2] > 240 && img.get_pixel(20, 0)[2] < 128, "plain and rounded");
        assert_eq!(g.plain_draws, 2, "the two unmasked runs on the plain pipeline");
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn a_tiled_texture_repeats() {
        let Some(mut g) = Gpu::new_headless(40, 10) else { panic!("no GPU adapter") };
        let mut t = image::RgbaImage::from_pixel(2, 1, image::Rgba([0, 0, 0, 255]));
        t.put_pixel(0, 0, image::Rgba([255, 0, 0, 255]));
        g.upload_tiled(5, &t);
        let mut s = Scene::new([0.0, 0.0, 0.0, 1.0]);
        s.push(Tex::Image(5), Quad::rect_uv(Rect { x: 0.0, y: 0.0, w: 40.0, h: 10.0 }, [0.0, 0.0, 4.0, 1.0], [1.0; 4]));
        let img = g.read_back(&s, [40.0, 10.0]);
        // four repeats of red|black across 40 px: red near x = 2, 12, 22, 32
        for x in [2, 12, 22, 32] {
            assert!(img.get_pixel(x, 5)[0] > 200, "x {x}: {:?}", img.get_pixel(x, 5));
        }
        for x in [7, 17, 27, 37] {
            assert!(img.get_pixel(x, 5)[0] < 60, "x {x}: {:?}", img.get_pixel(x, 5));
        }
    }
}
