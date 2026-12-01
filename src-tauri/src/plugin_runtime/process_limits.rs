use std::io;

#[cfg(any(target_os = "linux", target_os = "windows"))]
const NATIVE_MEMORY_LIMIT: usize = 256 * 1024 * 1024;

// Apply the resource limits in the worker before reading any plugin code.
#[cfg(unix)]
pub(super) fn apply() -> io::Result<()> {
    // Only the child calls this function. Limits can be tightened without privileges.
    unsafe {
        for (resource, bound) in [
            (libc::RLIMIT_CORE, 0),
            (libc::RLIMIT_FSIZE, 0),
            (libc::RLIMIT_NOFILE, 16),
            #[cfg(target_os = "linux")]
            (libc::RLIMIT_DATA, NATIVE_MEMORY_LIMIT as libc::rlim_t),
        ] {
            let mut limit = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::getrlimit(resource, &mut limit) != 0 {
                return Err(io::Error::last_os_error());
            }
            limit.rlim_max = limit.rlim_max.min(bound);
            limit.rlim_cur = limit.rlim_cur.min(limit.rlim_max);
            if libc::setrlimit(resource, &limit) != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        #[cfg(target_os = "linux")]
        {
            if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 {
                return Err(io::Error::last_os_error());
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub(super) fn apply() -> io::Result<()> {
    use windows::{
        Win32::{
            Foundation::CloseHandle,
            System::{
                JobObjects::{
                    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
                    JOB_OBJECT_LIMIT_PROCESS_MEMORY, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                    JobObjectExtendedLimitInformation, SetInformationJobObject,
                },
                Threading::GetCurrentProcess,
            },
        },
        core::PCWSTR,
    };

    // The worker belongs to this anonymous job for the rest of its lifetime.
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).map_err(io::Error::other)?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = 1;
        limits.ProcessMemoryLimit = NATIVE_MEMORY_LIMIT;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
        .and_then(|()| AssignProcessToJobObject(job, GetCurrentProcess()));
        let closed = CloseHandle(job);
        set.and(closed).map_err(io::Error::other)
    }
}
