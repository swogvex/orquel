# tasks and plans

A task runs in the background on its own model while you do something else. A plan is a group of tasks that a coordinator proposes and you approve.

## Start a task
Open `[t]` and choose **+ task**. Give it a name, say what to do and choose a model.

Each provider has its own queue: up to three tasks at once in the cloud, and one at a time for local models and plans. If a provider says "too many requests", only its queue waits and tries again.

## Make a plan
1. Choose **+ plan** and describe what you need.
2. Pick the **coordinator**, the model that splits the work.
3. Press **propose a plan**. Change steps and models as you like.
4. Run it. Steps wait for the ones they need, and two steps never change the same file at once.

The coordinator joins the results into one answer. Save a good plan as a **recipe** to use it again.

If the coordinator does not give a valid plan, try again or choose a more capable model.

## Pause everything
`Ctrl Shift P` pauses every task and agent. Press it again to go on.

## If the app closes
Nothing starts again on its own. What was running appears under **waiting for you**, with three choices: resume, start over or discard.
