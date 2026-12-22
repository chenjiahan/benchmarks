// Linux x64 dashboard diagnostic. No Rust allocation inside the allocator.
use mimalloc::MiMalloc;
use std::alloc::{GlobalAlloc,Layout};
use std::sync::atomic::{AtomicUsize as A, Ordering::Relaxed};
struct Meter;
#[global_allocator]
static GLOBAL: Meter = Meter;
static LIVE: A = A::new(0);
static PEAK: A = A::new(0);
static OPS: A = A::new(0);
static PHASE: A = A::new(0);
static CALLS: [A; 5] = [const { A::new(0) }; 5];
static BYTES: [A; 5] = [const { A::new(0) }; 5];

unsafe extern "C" {
    fn dprintf(fd:i32,fmt:*const std::ffi::c_char,...)->i32;
    fn open(path:*const std::ffi::c_char,flags:i32,...)->i32;
    fn read(fd:i32,buf:*mut std::ffi::c_void,len:usize)->isize;
    fn close(fd:i32)->i32;
}
fn rss()->usize {
    let mut buf=[0u8;128];
    unsafe {
        let fd=open(c"/proc/self/statm".as_ptr(),0);
        if fd<0 {return 0}
        let n=read(fd,buf.as_mut_ptr().cast(),buf.len());
        close(fd);
        if n<=0 {return 0}
    }
    buf.split(|x|*x==b' ').nth(1).unwrap_or_default().iter()
        .take_while(|b| b.is_ascii_digit()).fold(0usize,|a,b|a*10+usize::from(*b-b'0'))*4096
}
fn sample(stage:usize,marker:usize) {
    let l=LIVE.load(Relaxed);
    let p=PEAK.load(Relaxed);
    unsafe { dprintf(2,c"MEM %zu %zu %zu %zu %zu\n".as_ptr(),stage,marker,l,p,rss()); }
}
#[unsafe(no_mangle)]
pub extern "C" fn dashboard_mark(phase:usize) {
    PHASE.store(phase,Relaxed);
    sample(phase,1);
}
fn update(old:usize,new:usize) {
    if new!=0 {
        let i=match new {0..=64=>0,65..=256=>1,257..=1024=>2,1025..=16384=>3,_=>4};
        CALLS[i].fetch_add(1,Relaxed);
        BYTES[i].fetch_add(new,Relaxed);
    }
    if new>old {
        let n=LIVE.fetch_add(new-old,Relaxed)+new-old;
        if n>PEAK.load(Relaxed) {PEAK.fetch_max(n,Relaxed);}
    } else {
        LIVE.fetch_sub(old-new,Relaxed);
    }
    if OPS.fetch_add(1,Relaxed)%8192==0 {sample(PHASE.load(Relaxed),0);}
}
unsafe impl GlobalAlloc for Meter {
    unsafe fn alloc(&self,l:Layout)->*mut u8 {
        let p=unsafe {MiMalloc.alloc(l)};
        if !p.is_null(){update(0,l.size());} p
    }
    unsafe fn alloc_zeroed(&self,l:Layout)->*mut u8 {
        let p=unsafe {MiMalloc.alloc_zeroed(l)};
        if !p.is_null(){update(0,l.size());} p
    }
    unsafe fn realloc(&self,p:*mut u8,l:Layout,n:usize)->*mut u8 {
        let q=unsafe {MiMalloc.realloc(p,l,n)};
        if !q.is_null(){update(l.size(),n);} q
    }
    unsafe fn dealloc(&self,p:*mut u8,l:Layout) {
        update(l.size(),0);
        unsafe {MiMalloc.dealloc(p,l)}
    }
}
#[used]
#[unsafe(link_section=".fini_array")]
static FINISH: extern "C" fn() = report;
extern "C" fn report() {
    sample(99,1);
    for i in 0..5 {
        unsafe { dprintf(2,c"BUCKET %zu %zu %zu\n".as_ptr(),i,CALLS[i].load(Relaxed),BYTES[i].load(Relaxed)); }
    }
}
