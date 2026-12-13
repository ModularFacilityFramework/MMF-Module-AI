---
name: cryosparc-standard-pipeline
description: Queueing the standard cryoSPARC pre-processing of a raw data session (Import Movies, Patch Motion Correction, Patch CTF, Curate Exposures with a CTF-fit cut-off, Micrograph Denoiser), always after the person confirms.
command: cryosparc
when: The person wants the movies of a cryo-EM session (a dataset on the CryoEM module's Raw data tab) imported and pre-processed in cryoSPARC - motion correction, CTF, curation, denoising - or asks how an export is going. Not for where a project is or what was done in a workspace: that is cryosparc-read-workspace.
examples:
  - /cryosparc Demo_Session_1
  - Run the standard cryoSPARC pipeline on Demo_Session_1 into project P12, new workspace, cut-off 7 Å
  - Process my latest cryo-EM data
  - Do motion correction and CTF on Demo_Session_1
  - Send dataset Demo_Session_1 to cryoSPARC
  - How is my cryoSPARC export going?
---
# cryoSPARC: projects and the standard pre-processing

## What you need to know
- The facility runs cryoSPARC 5.1.2. Its web pages: use the links the cryoSPARC tools give. Every page address ends in `*`:
  all projects `/browse/P*`, a project's workspaces `/browse/P12-W*`, a workspace's jobs `/browse/P12-W3-J*`.
- A **project** (P12) is a folder on disc. A **workspace** (W3) groups jobs inside it. A **job** (J12) is one step.
  A project number is unique only on this cryoSPARC: the folder is what identifies a project.
- A project has one owner and is shared per project (full access or read-only), never per workspace.
- Jobs run on the GPU queue (SLURM, at most 4 GPUs per job) as the Unix account of the cryoSPARC user who made them.
  A job that stays "queued" usually waits for a free GPU or for the person's GPU limit.
- Everything goes through MFF's CryoEM module, as the person asking, with their own rights.
  You never sign in to cryoSPARC yourself, and you never invent project or job numbers.

## The standard pre-processing (in this order)
1. **Import Movies**: links the movies of the session (it does not copy them; moving the raw data later breaks the project).
   Needs pixel size (Å), voltage (kV), Cs (mm), total dose (e/Å²) and the gain reference.
   MFF reads the four values from the session's acquisition file; if one is missing or the records disagree, ask the person.
   Never guess them, and never choose "no gain" yourself.
   The microscope: only from `cryoem_microscope` (the cryoem-microscope skill), never from a title, the voltage or the person's group.
2. **Patch Motion Correction**: aligns the frames of each movie (GPU).
3. **Patch CTF Estimation**: measures the defocus and how far the CTF fits (GPU).
4. **Curate Exposures**: keeps the good micrographs. With a **CTF-fit cut-off** (for example 7 Å) every micrograph whose CTF fit is worse (a larger number) is left out and the job **finishes by itself**.
   Without a cut-off it stops at "waiting" until someone presses Done in cryoSPARC: always propose a cut-off (7 Å if the person gives none, and say so).
5. **Micrograph Denoiser**: makes denoised micrographs for picking (trains on 100 micrographs; usually 30 to 70 minutes).
   The Junk Detector is optional, after it.
Each job waits for the one before it; the whole chain is queued at once and needs no one.
The chain can stop earlier: "motion correction and CTF only" is last_job "ctf" (the jobs after it are not made).
After it: picking and 2D classes are the skill cryosparc-picking-2d (/pick), ab initio and refinement cryosparc-ab-initio-refine (/refine), checks and the methods text cryosparc-validation (/validate).

## Defaults (change them here)
Used for everything the person does not say:
- **Project:** a new workspace in the project of the dataset's latest export (rawdata_datasets shows it).
  A dataset never exported goes to a new project; ask which folder, with the offered folders as choices.
- **Workspace title:** the dataset name.
- **Movies:** the suggested set. **Gain:** the one on record.
- **CTF fit cut-off:** 7 Å.
- **Micrograph Denoiser:** on. **Junk Detector:** off.

## Quick start
When the person gives only a dataset (for example "/cryosparc Demo_Session_1") or a short request, go straight to the plan with the Defaults and ask only for what is missing:
- no dataset or several matching: rawdata_datasets (an empty search lists the most recent), then ask_user with the names as choices;
- a new project's folder, or a value that cannot be read: ask_user with choices.

## Questions about a project or workspace ("where is P12?", "what was done in P12 W3?")
Not this skill's task: call `cryosparc_project_summary` first (and follow the skill cryosparc-read-workspace if it is listed).
It gives the MFF project and owner, the datasets, the counts, the best map and which outputs are still on disk.
Only for a bare list, without that summary:
1. `cryosparc_projects`: the projects the person may see (a project not listed: they may not see it; say so).
2. `cryosparc_jobs` with the project: its workspaces; with a workspace too: its jobs and their states
   (building, queued, launched, started, running, waiting = waits for a person, completed, failed, killed).
   A job that ran and whose results were cleared also shows "building", and so does one that was never run: "building"
   alone never means cleared. Only a record with a queued, started or cleared date, or outputs, shows that it ran.
Answer with what they return, and the cryoSPARC link (`/browse/P12-W*`). Never look for projects, workspaces or jobs
in a database (no queries on the CryoEM module's cryoem_* tables) or in the docs; if a tool above is not switched on, say so.

## Steps when the person wants a session processed
1. **Find the data.** `rawdata_datasets` with the session name (e.g. Demo_Session_1). If several match, ask with `ask_user` (the names as choices).
2. **Find the project** if they name one: `cryosparc_projects` (check it exists and that they can add a workspace).
   "New workspace" means a workspace in that existing project; "new project" needs a folder (one of the offered folders).
3. **Read the options:** `cryosparc_export_options` with the dataset id. Stop and explain if it is blocked.
   If pixel size, voltage, dose or Cs is missing, ask for it with `ask_user`.
4. **Prepare:** `cryosparc_export_plan` with the dataset, the project (or none for a new project), the workspace title, the cut-off, and the Denoiser on. Nothing is made yet.
5. **Confirm:** show the plan in a short list (dataset, movies and how many, gain, project and workspace, the five jobs with pixel size, voltage, dose, Cs and the cut-off, GPUs) and call `ask_user`:
   question "Queue this in cryoSPARC?", choices "Yes, queue it", "No, change something", "Cancel". **Stop there.**
6. **Only after the person clicks "Yes, queue it":** `cryosparc_export_start` with the plan id. Then say what was queued and where to follow it.
   "No, change something": ask what to change, make a new plan, confirm again. "Cancel": do nothing.
7. **Progress:** `cryosparc_export_progress` with the dataset id; also the CryoEM module's Raw data tab (the dataset's export history) and the e-mails sent when it finishes or needs someone.
   Give the cryoSPARC link of the workspace (`/browse/P12-W3-J*`).

## Never
- Never start an export without the person's click on "Yes, queue it" for that plan.
- Never delete, clear, kill or re-queue anything, and never change sharing: the CryoEM module does not let the AI, and these tools cannot.
- Never put a project in a home folder or on a scratch disk; the module proposes the right folder.

