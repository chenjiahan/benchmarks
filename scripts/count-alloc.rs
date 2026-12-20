// Linux-only diagnostic replacement for rspack_allocator in a separate CI build.
use std::alloc::{GlobalAlloc, Layout};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use mimalloc::MiMalloc;

struct Meter;
#[global_allocator]
static GLOBAL: Meter = Meter;

// Separate counters for worker threads to avoid shared cache-line contention.
// Every slot is atomic, so any collisions after 256 threads are safe.
#[repr(align(128))]
struct Counters([AtomicUsize; 4]);
static COUNTS: [Counters; 256] = [const { Counters([const { AtomicUsize::new(0) }; 4]) }; 256];
static NEXT: AtomicUsize = AtomicUsize::new(0);
thread_local! { static INDEX: usize = NEXT.fetch_add(1, Relaxed) % 256; }

fn record(kind: usize, n: usize, ptr: *mut u8) -> *mut u8 {
    if !ptr.is_null() {
        INDEX.with(|&i| {
            let row = &COUNTS[i].0;
            row[kind].fetch_add(1, Relaxed);
            row[3].fetch_add(n, Relaxed);
        });
    }
    ptr
}

// Forward each operation unchanged to the normal allocator. Count successes only.
unsafe impl GlobalAlloc for Meter {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        record(0, l.size(), unsafe { MiMalloc.alloc(l) })
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        record(1, l.size(), unsafe { MiMalloc.alloc_zeroed(l) })
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        record(2, n, unsafe { MiMalloc.realloc(p, l, n) })
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { MiMalloc.dealloc(p, l) }
    }
}

// Report once at library shutdown without running any extra JS hooks.
#[used]
#[unsafe(link_section = ".fini_array")]
static FINISH: extern "C" fn() = report;
extern "C" fn report() {
    unsafe extern "C" {
        fn dprintf(fd: i32, format: *const std::ffi::c_char, ...) -> i32;
    }
    let totals: [usize; 4] = std::array::from_fn(|j| COUNTS.iter().map(|v| v.0[j].load(Relaxed)).sum());
    unsafe {
        dprintf(2, c"RSPACK_ALLOC %zu %zu %zu %zu\n".as_ptr(),
            totals[0], totals[1], totals[2], totals[3]);
    }
}
