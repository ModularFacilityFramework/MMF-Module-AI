---
name: abcfold-debug
description: Explains why one of the person's own ABCFold structure-prediction jobs failed, is stuck or was refused, from the job's own state, settings and log lines, and says what to do (or that facility staff must fix it).
command: abcfold
when: The person asks why their ABCFold (AlphaFold 3, Boltz, Chai-1, OpenFold 3, Protenix) job failed, stopped, timed out, ran out of memory, is still queued or pending, or was refused; or pastes an ABCFold error message.
examples:
  - /abcfold last
  - Why did my last ABCFold job fail?
  - My ABCFold job J12 says FAILED, what went wrong?
  - ABCFold says "Waiting to be sent to Slurm", why?
---
# Explain an ABCFold job's problem

## Find the job
- Named job (J12, a name): call `abcfold_job_diagnosis` with it. "My last job failed / why did my last job fail":
  "last failed" (the newest job that failed); "my last job": "last" (the newest, whatever its state).
- No job named: call `abcfold_jobs` once, pick the newest FAILED / TIMEOUT / OUT_OF_MEMORY / NODE_FAIL / queued one that
  fits the question, then `abcfold_job_diagnosis`. Never ask for a job number before looking.
- Only the person's own jobs can be read. If the tool says there is no such job, say so and list their newest jobs.
- A pasted message without a job: match it to the list below.

## Read it in this order
1. job.stage and job.status; 2. job.failureReason (its last line); 3. slurm.state, slurm.reason, slurm.exitCode;
4. the end of logs.stderr (the last ERROR or Traceback line, and the lines just above it), then logs.stdout;
5. the settings (models, sequence lengths, copies, MSA search) and requested (mem, time, gres) if they explain it.
Exit codes are usually only "1" or empty: they do not tell failures apart. 137 / signal 9 = killed (often memory);
143 / signal 15 = stopped (cancelled or time limit).
Not errors, never report them: progress bars ("RUNNING 40%|...| [elapsed ...]"), "INFO ... Sleeping for Ns",
"Running Alphafold3", colour codes, "MSA library: nothing was written to it".

## Answer, short
- **What happened**: the job's own words, quoted briefly (one line of the log or the reason).
- **Why**: the matching cause below; say which line shows it.
- **What to do**: the user's own steps; or "facility staff must fix this" when it is a server setting, an account or
  a cluster problem (say what to tell them). Resubmit and Rerun reuse the job's folder and ERASE its old results: say
  so when you suggest them, and suggest Clone to keep them.
- If nothing below matches, say you do not know, quote the last error line, and suggest sending the job number to
  facility staff. Never invent a cause, setting, value or message. Never name internal tools.

## Causes
Refused before running (red message on the Run tab, nothing created):
- name missing; "At least one sequence entry"; an entry without id / sequence / SMILES or CCD (ids must differ);
  "At least one model must be selected"; copies 1-50, proteins only.
- Project: none chosen, read-only ("needs write access"), archived, the template, or no access: pick a project the
  person can write in, else ask the project owner.
- Setup values: environment name, partition, memory (e.g. 64G), wall time (24:00:00 or 2-00:00:00), CPUs 1-1024,
  GPUs 1-64: correct them on Setup (they apply to new jobs).
- Affinity (Boltz-2): SMILES only normal characters; CCD letters and digits; chain letters and digits. Custom
  template: a file in the person's own workspace.
- "... not set up on this server. Ask an administrator." or "Workspace storage is not available": staff.
Not sent to Slurm yet:
- "queued": normal, only a few jobs per person go to the cluster at once; it goes out by itself.
- "MFF user ... is not a Slurm user": no cluster account; staff must add it; the job waits and retries.
- "Waiting to be sent to Slurm: <unreachable/refused>": cluster down; it goes out later by itself.
- "This account cannot use ABCFold right now" / "no write access": account disabled or read-only; staff.
- "Failed to submit to Slurm: <reason>": now a draft; fix what the reason names, then Resubmit.
- "may or may not be in the Slurm queue": do not Resubmit or Delete yet; check the queue first.
- "queued before an update": press Resubmit or Rerun. "queue is busy" / "MFF is restarting": try again in a minute.
- "Cancelled before it was sent to Slurm": the person cancelled it. A draft with no reason: never sent; press Run.
Ended badly (slurm.state):
- FAILED: the program stopped; read the log (next part).
- TIMEOUT: raise "Longest job time" on Setup (not above the partition's limit), or fewer models / seeds / copies.
- OUT_OF_MEMORY, "Killed", exit 137: raise memory on Setup, or fewer / shorter chains or copies.
- NODE_FAIL, BOOT_FAIL, PREEMPTED: the cluster's fault; Resubmit; if it repeats, tell staff.
- CANCELLED: stopped by the person or staff.
- No logs at all ("ended this job without ever starting its script"): read slurm.reason, e.g. PartitionTimeLimit =
  asked time above the partition's maximum; invalid partition or GPU request; account limits. Lower them, or staff.
- PENDING for long is not an error: waiting for GPUs (reason "Resources" or "Priority").
In the log:
- "Model parameters directory not found: None": the server's AlphaFold 3 parameters setting is missing. Staff must set
  it. Meanwhile the person can run without AlphaFold 3 (the other programs may work).
- "IndexError: list index out of range" at "af3_out_dir": AlphaFold 3 itself failed earlier and wrote nothing; look
  above in the logs for its real error; if none, Rerun once, then staff.
- "must contain `dialect` and `version`" or "unrecognized arguments: -r": an old job; Rerun with the current version.
- "micromamba / conda was not found", cannot activate environment, "command not found: abcfold": the environment on
  Setup is wrong or broken; check its name (default "abcfold"), else staff.
- Invalid sequence: one-letter amino-acid code only, one chain per entry, no ">" header, no digits, spaces or "*".
- Invalid SMILES (RDKit) or unknown CCD code; an entry has a SMILES or a CCD code, not both.
- Duplicate or invalid chain ids: short unique letters or digits.
- "CUDA out of memory", RESOURCE_EXHAUSTED, XLA out of memory: too big for the GPU: fewer residues or copies, fewer
  models at once, or ask staff for a larger-GPU partition.
- "No CUDA-capable device", driver or nvidia-smi errors: a bad node; Resubmit; if it repeats, tell staff.
- MMseqs2 (public ColabFold service) errors, timeouts, "Too many requests": retry later, or untick MMseqs2 to use the
  local database if the site has one.
- Local database files missing ("No such file or directory" under the database folder): staff.
- "No space left on device", "Disk quota exceeded": workspace full; download, then Delete old jobs.
- "Permission denied" in the job folder: remove the leftover files in the person's own workspace, else staff.
- Boltz, Chai-1, OpenFold 3 or Protenix failing alone (weights not found, unsupported ligand): the program named in
  the last Traceback; rerun with the programs that worked.
- No report: "Skip visualizations" was ticked, or no program produced a structure.
