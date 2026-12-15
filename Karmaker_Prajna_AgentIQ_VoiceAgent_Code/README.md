# What I built
I built a voice assistant that simulates real calls for after hours calls for BrightSmile Dental. The frontend uses HTML, the backend is JavaScript, and the AI API I chose to use was OpenAI's. 

# How to try it
Input an openAI API key into the .env file. Node.js 20 is the dependency required to run this project. Run npm start and open it on a browser. 

# Flow Outline
A user clicks on the Call BrightSmile button and the AI assistant greets the user. The user can interrupt at any time by clicking the button. The AI will respond after several seconds. The user can click the button that will say End Call to end the call. The user can click the New Call button to create a new call. The records are updated in the mock-calendar based on the bookings and records of the call are stored in the website at the Staff records link in the top right corner.

# Where Mock Data Lives
Mock data is in the data folder in the JSON format.

# How Requested Status Is Handled
After a user requests a booking, two record is produced for that time using the text from the conversation. One record for the call that follows the JSON record in the instructions and a change in the mock-calendar, which will change the status of a slot to requested.

# Structured Record Sample
{
  "record_type": "booking_request",
  "status": "requested",
  "service": "Cleaning",
  "slot": null,
  "caller_name": null,
  "mobile": null,
  "urgency": "normal",
  "notes": "Requested Monday morning cleaning; not available. Offered Tuesday 10:00am or Wednesday 3:00pm.",
  "reason": null
}

# What I tested
First I tested all 4 cases listed in the instructions. Then I tested the bonus case.

# Weaknesses Found, Fixed, and Test Result
I found a weakness in the emergency case. The AI assistant originally did not ask me the severity of the tooth pain, so I fixed the prompt to make sure it asks first. I also ran into an issue when dealing with the bonus feature of duplicate slots. The AI assistant would mistakenly tell the user the slot was gone after saying it was available during the same phone call, so I made sure that the AI assistant would only let the user know that the slot was taken if it was a different session ID.

# What does not work yet
The AI assistant does not confirm spelling of names yet. The AI does not make sure that the phone number actually makes sense.

# What I would do with one more hour, top two fixes in order.
The first fix I would make is spelling out the names to make sure of the correct spelling as that could impact records and bookings. Although the assistant already repeats the phone numbers, my second fix would be to try to check whether the numbers make sense. However, this could be a nuanced fix because it is different for different countries. 

# Tools and Help I Used
I used Codex to create a turn based voice assistant and then used it to make tweaks I suggested, such as how to make sure double bookings weren't created.

# Approximate Time log for 90 minutes
0 - 5: Turn based voice assistant template
5 - 15: Wrote the prompt for the assistant according to the instructions
15 - 20: Generated a mock calendar for the AI to use
20 - 25: Created JSON record based on calls
25 - 45: Tested out the calls in the instructions and changed the prompt for emergency call
45 - 60: Debugged duplicate prevention
60 - 70: Recorded the required test calls 
70 - 75: Recorded the bonus feature
75 - 90: Wrote ReadMe
