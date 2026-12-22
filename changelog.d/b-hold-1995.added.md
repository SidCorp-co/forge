**A project can hold a runner box, and every project on it reads the hold.** `PUT projects/:id/machine-holds` names who holds it, why and until when; an expired hold frees itself on the read.
